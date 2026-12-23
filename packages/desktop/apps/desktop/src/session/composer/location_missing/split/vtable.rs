//! Plain-function-pointer vtable returned across the `#[rune::split("composer_guards")]` boundary.
//!
//! Referencing the recovery and deep-link dialog
//! implementations exclusively inside [`build_module`] keeps their rendering trees, refusal
//! decoders, and mutation helpers out of `main.wasm` on
//! split `wasm32` builds while preserving zero-frame synchronous calls on native and unsplit web.

#![deny(unsafe_code)]

use opencode_ui::palette::Pal;
use rune::machine::Attempt;
use rune::{Cx, El, Tx};

use super::super::sync::Location;
use super::location;
use crate::App;
use crate::project_switcher::WorktreePick;

/// `Copy` vtable of plain function pointers returned across `#[rune::split("composer_guards")]`.
#[derive(Clone, Copy)]
pub(crate) struct ComposerGuardsModule {
    pub(crate) location_panel: fn(&App, &Pal) -> El,
    pub(crate) location_poll_card: fn(&mut App, f64, &mut Tx) -> bool,
    pub(crate) location_recover: fn(&mut App, &Location),
    pub(crate) location_picker_settled: fn(&mut App, Attempt, Option<String>, &mut Tx),
    pub(crate) location_worktree_picked: fn(&mut App, WorktreePick, &mut Tx),

    pub(crate) deep_links_dialog: fn(&App, &Pal, &Cx<App>) -> Vec<El>,
    pub(crate) deep_links_decline_current: fn(&mut App, &mut Tx),
    pub(crate) deep_links_drain: fn(&mut App, &mut Tx) -> bool,
}

pub(super) fn build_module() -> ComposerGuardsModule {
    ComposerGuardsModule {
        location_panel: super::super::view::panel,
        location_poll_card: location::poll_card,
        location_recover: location::recover_location,
        location_picker_settled: location::picker_settled,
        location_worktree_picked: location::worktree_picked,

        deep_links_dialog: crate::deep_links::dialog_ready,
        deep_links_decline_current: crate::deep_links::decline_current_ready,
        deep_links_drain: crate::deep_links::drain_ready,
    }
}
