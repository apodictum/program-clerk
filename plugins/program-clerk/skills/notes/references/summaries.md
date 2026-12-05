# Keeping a note's summary true

A note's summary, in its `agent:` block, is what search ranks it by and what each session's brief
reads. Keep it true in the same write that changes the note, with the write's `agent` patch, so no
later sweep has to read the note again.

- Send `agent: {}` when every statement of the summary still holds after the write, as on an append
  of more entries of the kind it describes.
- Send `agent: {summary: "…"}` when the new text opens something the summary does not cover, or
  removes something it names. Keep its form: what the note holds and its span, never a clause for
  each write. Recheck a dated or positional claim in it ("through …", "next").
- A move or a removal out of a note restates its summary: `from_agent: {summary}` on `move_item`,
  `agent: {summary}` on `remove_item`. For several moves out of one note in a row, restate it on the
  last one alone, since the server refuses a summary sent again unchanged.
- A new note gets its summary in the `write_file` that makes it, as `agent: {summary}` in its
  frontmatter.
- A `## ` section appended to a split note becomes a piece of its own; a folder grouped by subject
  takes a lesson in its subject's piece instead. A folder's own summary is `/sweep`'s.
- An answer with `unenriched: true` or `agent_stale: true` left a note without a current summary:
  give it one with `replace` and `agent: {summary: "…"}` while the note is still in your context.
