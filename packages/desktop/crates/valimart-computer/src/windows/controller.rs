use super::{
    Action, Error, Snapshot, Window,
    frame::Proof,
    input,
    target::{Approval, Candidate, Dpi, Target},
};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

enum State {
    Idle,
    Choices(Approval, Vec<Candidate>),
    Selected(Target, Option<Box<Proof>>),
}

/// The UI owns this half. Revocation never waits for a foreign window to respond.
pub struct Grant(Arc<AtomicBool>);

impl Drop for Grant {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(super) struct Permit(Arc<AtomicBool>);

impl Permit {
    pub(super) fn check(&self) -> Result<(), Error> {
        if self.0.load(Ordering::Acquire) {
            Err(Error::Stale)
        } else {
            Ok(())
        }
    }
}

/// Exclusively owned by a single session. No locks are held across Win32 calls.
pub struct Computer {
    state: State,
    permit: Permit,
}

impl Computer {
    pub fn grant() -> (Grant, Self) {
        let grant = Grant(Arc::default());
        let permit = Permit(Arc::clone(&grant.0));
        (
            grant,
            Self {
                state: State::Idle,
                permit,
            },
        )
    }

    pub fn windows(&mut self) -> Result<Vec<Window>, Error> {
        self.permit.check()?;
        let _dpi = Dpi::physical()?;
        let previous = match std::mem::replace(&mut self.state, State::Idle) {
            State::Choices(approval, _) => Some(approval),
            State::Selected(target, _) => Some(target.approval().clone()),
            State::Idle => None,
        };
        let approval = Approval::full_access(previous.as_ref())?;
        let choices = approval.list(&self.permit)?;
        let list = choices.iter().map(Candidate::window).collect();
        self.state = State::Choices(approval, choices);
        Ok(list)
    }

    pub fn select(&mut self, id: &str) -> Result<(), Error> {
        self.permit.check()?;
        let State::Choices(approval, choices) = &self.state else {
            return Err(Error::Stale);
        };
        let choice = choices.iter().find(|c| c.id == id).ok_or(Error::Stale)?;
        let _dpi = Dpi::physical()?;
        let allowed = choices.iter().map(Candidate::root).collect();
        let target = approval.select(choice, allowed)?;
        self.state = State::Selected(target, None);
        Ok(())
    }

    pub fn capture(&mut self) -> Result<Snapshot, Error> {
        self.permit.check()?;
        let State::Selected(target, proof) = &mut self.state else {
            return Err(Error::Stale);
        };
        *proof = None;
        let _dpi = Dpi::physical()?;
        let (image, current) = Proof::capture(target, &self.permit)?;
        *proof = Some(Box::new(current));
        Ok(image)
    }

    pub fn act(&mut self, id: &str, action: Action) -> Result<(), Error> {
        self.permit.check()?;
        let State::Selected(target, proof) = &mut self.state else {
            return Err(Error::Stale);
        };
        if proof.as_ref().is_none_or(|p| p.id != id) {
            return Err(Error::Stale);
        }
        // 在原生调用前消费凭据。系统超时也不能证明目标尚未接收消息。
        let proof = proof.take().ok_or(Error::Stale)?;
        input::validate(&action, proof.size)?;
        let _dpi = Dpi::physical()?;
        proof.verify(target, &self.permit)?;
        input::dispatch(target, &self.permit, &proof, action)
    }
}
