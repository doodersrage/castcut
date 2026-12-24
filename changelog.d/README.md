# Notes for the next release

A pull request that changes something people notice adds one file here, named after its branch or
issue: `changelog.d/911-write-it-keeps-words.md`. Two branches never edit the same file, so they
can't conflict.

Write one or more bullets for the person who uses Castcut: what is different now, in plain words.

```markdown
- Short: words you type on another moment while "Write it" is running are kept.
```

- No heading, no version number, no names of real Casts.
- A change nobody notices (tests, CI, refactoring) needs no file; its commits are listed anyway.
- The release puts the notes at the top of its section in `CHANGELOG.md` and of the GitHub Release,
  then deletes the files (`scripts/update-changelog.mjs`). This README stays.
