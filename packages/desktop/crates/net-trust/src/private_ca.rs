use std::sync::Arc;

/// Scoped to a caller-verified origin. Never follow redirects with this additional trust.
pub fn config(pem: &str) -> Option<ureq::config::ConfigBuilder<ureq::typestate::AgentScope>> {
    let ca = ureq::tls::Certificate::from_pem(pem.as_bytes()).ok()?;
    let tls = ureq::tls::TlsConfig::builder()
        .root_certs(ureq::tls::RootCerts::Specific(Arc::new(vec![ca])))
        .build();
    Some(
        crate::with_external_buffers(crate::agent_config())
            .tls_config(tls)
            .https_only(true)
            .max_redirects(0),
    )
}
