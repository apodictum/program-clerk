# A note's format

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

What a note written by hand carries: its frontmatter, its links, its tags, and its relations.

## Frontmatter

Every note has `title`, `type`, `status`, `created`, and `updated`; the server sets the last two.

- **`type`** is one of `permanent` (a topic note: there is no `topic` type), `project`, `design`,
  `research`, `plan`, `query`, `log`, `state`, `queue-item`, `idea`, `bug-report`, `fleeting`,
  `meta`, or `index`.
- **`status`** is one of `active`, `draft`, `done`, `superseded`, or `archived`.
- **A note of type `permanent`, `project`, `design`, `research`, or `query` takes a summary,** sent
  as `agent: {summary}` in the write that makes it: one or two sentences that search ranks the note
  by. Its shape and fields are in `${CLAUDE_PLUGIN_ROOT}/skills/sweep/references/enrich.md`, § The
  `agent:` block and § Field guide.
- **`tags`, `edges`, and `related`** follow the sections below.

## Links

- **A note:** a wikilink by its path from the account's root, without `.md`: `[[topics/auth-flow]]`.
  A topic note links at least two other notes, which `/pc lint` counts.
- **A data file, or a folder of them:** a wikilink by its full path, such as
  `[[projects/shop/data/stalls/2026-10.jsonl]]`. A session's log is a data file too.
- **A ticket:** its short reference, written bare and never inside a markdown link, since the note's
  page links it. In a note under `projects/<project>/`, `#233` is issue or pull request 233 of the
  project's GitHub repository; `owner/repo#233` is another repository's, from any note; a key such
  as `ENG-123` is a Linear or Jira ticket when the project's trackers declare that key with a `url`.
- **Anything else outside the notes:** a markdown link whose text says what it is.

## Tags

Tags come from the account's taxonomy. Before a write that carries `tags`, check the names with
`tag_nearest({tags: [...]})`, or `tag_nearest({text: <the summary>})` when you have none yet, and
take an existing tag whose description covers the note. Write with `strict_tags: true`: a name
outside the taxonomy is then a 409 `unknown_tags` carrying the nearest tags, and nothing is written.
Mint a tag with `tag_create`, with a description of what a note carrying it is about, only when no
existing tag fits.

## Relations

Declare what the note relates to, and how, in its frontmatter's `edges:` map, each target written as
a wikilink would name it: `edges: {"topics/auth-flow": "derived-from"}`. The types are `supersedes`,
`revises`, `derived-from`, `basis-for`, `cites`, `applies-to`, `contradicts`, and `related-to`;
`${CLAUDE_PLUGIN_ROOT}/skills/sweep/references/edges.md` § Judgment: seven types and one alias says
when each applies. Write with `strict_edges: true`, so a target that names no note refuses the
write. List a note related with no stronger claim in `related:`.

## Trackers

Where a project's work is tracked is declared with `/pc trackers`, never by hand.
