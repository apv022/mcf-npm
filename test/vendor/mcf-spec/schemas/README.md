# MCF schemas

Schemas are compartmentalized by MCF version:

- `1.0/` contains the complete MCF 1.0 validation profile.
- `1.1/` contains the current MCF 1.1 JSON Schema 2020-12 family.
- `1.2/` contains the schemas of the candidate `1.2-rc.1`. Limits (Section 35 of
  its specification) are not in the schemas; see `conformance/1.2/limits.yaml`.

Schemas validate JSON-compatible data after YAML parsing. Implementations must
also apply the normative semantic and filesystem rules from the specification.
