---
name: quirky-chat-visuals
description: Show a chart, diagram, table, report or mockup inline in this Quirky chat, or ask for a
  decision with buttons or a form. Use when a visual would help the user understand your answer or
  choose between options. Only available when the QUIRKY_CHAT_SCRATCH_DIR environment variable is set.
user-invocable: false
---

# Inline visuals in a Quirky chat

Quirky can show a visual inside your reply. Use one whenever it would make the answer clearer.
There are two ways, and they don't mix:

- An HTML page you write, for a layout or drawing of your own. It can't take an answer. See below.
- A view, for a comparison, a diagram, a choice or a form drawn by Quirky. See
  [Views](#views-comparisons-choices-and-forms).

## Writing the page

- Save it in the folder named by `QUIRKY_CHAT_SCRATCH_DIR` (`printenv QUIRKY_CHAT_SCRATCH_DIR`). If it's unset or you can't write there, skip the visual.
  This folder belongs to this chat and is kept as long as the chat. Save files meant for the
  project in the workspace.
- One complete HTML file per visual, directly in that folder, under 512 KB, with a new file name
  each time (e.g. `latency-by-region-7c1e.html`): letters, digits, `.`, `_`, `-`, ending in `.html`.
- Inline your styles, scripts and data. Libraries and fonts may load only from cdn.jsdelivr.net,
  unpkg.com, cdnjs.cloudflare.com, esm.sh, fonts.googleapis.com and fonts.gstatic.com. The page
  can't make network requests; use inline SVG or `data:` URLs for images.
- Don't size anything to the viewport height (`100vh`); Quirky fits the frame to your content.
- Optional: Quirky's theme colors are available as CSS variables (`--background`, `--foreground`,
  `--muted-foreground`, `--border`, `--primary`, `--chart-1` to `--chart-5`).

## Showing it

After the file exists, put this on its own line in your reply, outside any code block:

::quirky-visual{file="latency-by-region-7c1e.html" title="Latency by region"}

`file` is the bare file name, never a path; `title` is optional. At most 8 per reply.

## Views: comparisons, choices and forms

`quirky view guide` prints the format, every component and what this chat's host supports. If the
command fails, use a page or plain text instead. Start from one of its examples:

```sh
# also: choice, form, resource, resource-unavailable
quirky view guide --example comparison > "$QUIRKY_CHAT_SCRATCH_DIR/view.json"
quirky view open --spec "@$QUIRKY_CHAT_SCRATCH_DIR/view.json" --json
```

- Keep `viewId` and `version` from the result. To change the view, pass the version you read:
  `quirky view patch --id <viewId> --expected-version <version> --patch @patch.json`. After a
  `stale-version` error, run `quirky view get` and look again before you retry. To end a
  view that no longer applies: `quirky view close --id <viewId> --expected-version <version>`.
- Always write the gist, and any question with its options, in your message too. A user on an older
  app sees a read-only card or none. If the result has `nextSteps`, the card can't be answered there.
- After asking, end your turn. The answer arrives as an ordinary user message that starts with
  `My answer to`. If the user replies in their own words instead, use that.
- An answer is the user's choice, not an approval. Tools and permissions still ask on their own.
- Never ask for a password, token or key in a view.
- A view stays in this chat. If the user wants one to keep for the project, see whether `quirky view guide`
  has "Propose a view to keep". It uses a plugin's `resource_view_preview` tool, and
  `quirky view guide --example definition` prints a definition to start from. Only the user can save it:
  say that it waits for their review.
