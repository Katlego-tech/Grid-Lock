"""GridLock triage engine: assigns each report one of four tiers, grounded in its own text.

docs/design/triage.md. So far: the chain and its prompt (T031), and the
`report.received` consumer (T021). The handler behind it, rag-index client and repository
arrive with T030 and T032.
"""
