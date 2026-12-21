# GitHub Linguist Readiness Kit

Interleaf uses `editors/interleaf.tmLanguage.json` (`source.interleaf`) for syntax highlighting across VS Code, Shiki, docs sites, and eventually GitHub.com.

## Current status

- `.leaf` is **not** currently claimed in `github-linguist/linguist`'s `lib/linguist/languages.yml`.
- GitHub Linguist requires **at least 200 unique public `user/repo` repositories** using an extension before accepting a pull request adding it. Do **not** open a PR to `github-linguist/linguist` until public GitHub usage passes that threshold, or maintainers will close it automatically.

## Use today

Install the VS Code extension (`editors/vscode/`), or add a note in repos hosting `.leaf` files. Once Linguist merges `Interleaf`, `.gitattributes` disambiguation works as:

```gitattributes
*.leaf linguist-language=Interleaf
```

## PR checklist (once >=200 public repos use `.leaf`)

1. Verify current public usage with GitHub code search (`extension:leaf "v11n eng"` and `extension:leaf "by human:"`) showing >=200 unique `owner/repo` matches.
2. Add `languages.yml.snippet` (alphabetical order) to `lib/linguist/languages.yml` in a fork of `github-linguist/linguist`.
3. Register `editors/interleaf.tmLanguage.json` via `vendor/grammars/` / `grammars.yml` pointing at `https://github.com/dpshde/interleaf`.
4. Copy `samples/romans-8.leaf` and `samples/strongs-rule.leaf` into `samples/Interleaf/`.
5. Run `bundle exec rake samples && bundle exec rake test` and attach search-count evidence to the PR.
