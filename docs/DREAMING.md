# Dreaming in AI RV Harness

Select up to 10, 20 or 30 sessions in one language. Open **AI Center → Dreaming**, choose the Viewer, session language and session count, then run **Dry Run**. This previews eligible sources, input size and available capacity without generating a response. Start the run when the selection is correct. Provider calls can incur charges.

Dreaming uses the Viewer’s saved post-Reveal reflections. The review compares the selected experiences with the full AI Field Perception Lexicon. Larger selections may be reviewed in batches and combined into one summary. The final review can also return personal hypotheses.

| Document | What it holds | How Dreaming uses it |
| --- | --- | --- |
| Field Guide | Perceptual distinctions and cues | The Viewer revises its guide using the summary and the full lexicon. |
| Viewer Notes | Practical reminders about conducting sessions | The Viewer sees the settled guide to avoid duplication. This step receives no lexicon. |
| Hypotheses | Open questions and observations worth revisiting | The next review receives the notebook. The Viewer may include conclusions in the summary. The notebook itself stays out of both document requests. |

## Managing hypotheses

Open **AI Center → Viewer Learning → Hypotheses**. Each Viewer has one notebook across languages. You can read it and select 512 or 1024 estimated tokens. Changing capacity costs no model calls and preserves all text, even when the new capacity is smaller than the current document.

The Viewer can rewrite the whole notebook or clear it. An omitted notebook preserves the existing text. When the proposal exceeds capacity, Dreaming requests one shorter version. If that fails, the previous text remains available and the other updates can proceed. Check the warning and saved text in the run history.

## Interruptions and exports

STOP prevents further dispatches. Reopen the run to see whether Resume is available. If delivery is uncertain, check the provider history before approving a further paid attempt. An uncertain notebook correction can only be skipped. Already committed changes survive later interruptions.

An export includes the review, provider responses and private hypothesis text. Inspect it before sharing. After an upgrade, historical runs can differ in layout and available documents. New runs always use the full lexicon for review and Field Guide.

Before upgrading, create a database backup using the application’s backup controls and keep it outside the application data directory. Schema 055 removes experimental Dreaming V2 history and catalogues. Schema 056 adds the notebook. To roll back, restore a matching pre-upgrade backup with the previous build. Keep the current database separately so later work is not lost.

## Source selection and capacity estimates (schema 058)

A session can qualify in the Revealed state or in Completed with a valid completion time. It needs a saved Reveal and matching post-Reveal Viewer evidence for the selected Viewer, route and language. Training review failures can exclude a session. Research and telepathy are excluded. Closing a session cannot supply a missing review.

Dry Run estimates include room for output. A retry forecast may also reserve the entire previous output allowance. These numbers are planning estimates, not measured usage. An unconfirmed limit can produce a warning. For Custom OpenAI-compatible retries marked for checking at dispatch, the application checks the actual request before sending it. A known insufficient limit can still block a request.

## Session references and document corrections

New runs assign short labels such as `S01` and `S02` in the frozen order of selected sessions. The same label refers to the same session in every batch, synthesis and document update within that run. Harness resolves structured citations against the saved session IDs. It never guesses an unknown citation. Earlier runs retain their own contract.

For Field Guide and Viewer Notes, Harness can fix unambiguous JSON punctuation locally before validation. Original replies remain available in the history. If a complete text field can be read, the retry can report size, invalid references and formatting problems together. A partially extracted field is diagnostic evidence only. Training also checks both documents and retains its two-attempt budget.

If the second Dreaming proposal is oversized, the third and final request aims for 80% of capacity. With valid metadata, only the replacement text is requested. When other errors remain, the Viewer must also return the corrected summary and citations. The configured capacity remains the acceptance limit. A rejected final edit preserves the current document.
