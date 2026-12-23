# Keeping a note's summary true

Keep a note's summary, in its `agent:` block, true in the same write that changes the note, with the
write's `agent` patch.

- Send `agent: {}` when every statement of the summary still holds after the write, as on an append
  of more entries of the kind it describes.
- Send `agent: {summary: "…"}` when the new text opens something the summary does not cover, or
  removes something it names. Keep its form: what the note holds and its span, never a clause for
  each write. Recheck a dated or positional claim in it ("through …", "next").
- A move or a removal out of a note restates its summary: `fromAgent: {summary}` on `move_item`,
  `agent: {summary}` on `remove_item`. For several moves out of one note in a row, restate it on the
  last one alone, since the server refuses a summary sent again unchanged.
- A new note gets its summary in the `write_file` that makes it, as `agent: {summary}` in its
  frontmatter.
- A `## ` section appended to a split note becomes a piece of its own; a folder grouped by subject
  takes a lesson in its subject's piece instead. A folder's own summary is `/sweep`'s.
- An answer with `unenriched: true` or `agentStale: true` left a note without a current summary:
  give it one with `replace` and `agent: {summary: "…"}` while the note is still in your context.
- An answer with `oversized` names each note the write left past its size bound: bring it back under
  in this session by its `remedy`, moving text whole and rewording nothing. When the remedy needs a
  tool you don't have, tell the person that `/sweep` does it.

## Several edits in a row

Send edits that don't depend on each other in one message, as parallel calls, such as a decision and
the plan's line on it: each message reads the whole session again. Then read every answer, and mend
and send again an edit that was refused, since the others landed without it.

An edit waits for another's answer when it needs that edit's text, etag, or place in the order, as
two appends to one note do, or the last of several moves out of one.
