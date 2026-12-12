---
charlotte: patch
---

Change files from `charlotte add` have a blank line after the front matter, as Markdown formatters such as Oxfmt and Prettier write them, so a repo's format check passes on a fresh change file.
