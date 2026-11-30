"""GridLock triage engine: assigns each report one of four tiers, grounded in its own text.

docs/design/triage.md. So far: the chain and its prompt (T031), the
`report.received` consumer (T021), and the handler and repository that triage a report
(T030). The rag-index client arrives with T032.
"""
