# Zettra commander planning retries and terminal history

Status: implemented
Translation: current

[中文](2026-11-10-zettra-commander-recovery.zh.md)

## Abstract

A commander task could save a new planning input ID while retaining the old in-memory dispatch marker, leaving an explicit retry stuck. Ending a task before its plan materialized could also save a record that the next process refused to read. The relay now binds dispatch to the planning input ID and changes that ID after history confirms that an attempt settled. An unplanned task can be stored as ended with zero workers.

## Behavior and verification

- The existing bridge owns the accepted input and visible history. A request to check an active planning task does not replace its input. An uncertain delivery keeps its identity and requires review. Existing planning errors are checked against current history before retry, including records created by v1.13.30.
- The private ACP integration rejects an invalid plan without dispatching workers, exercises one explicit retry and verifies the resulting order. It also parses an actual saved ended record with zero assignments. The test uses synthetic task contents and agents.
- The live harness can pin an isolated run to a chosen set of runtime bytes. Its commander leg drives the normal lead-only entry, cancels a real worker, restarts the engine, explicitly retries and checks provenance through the paginated private conversation. The four-provider leg exercises a separate dependency and export path.
