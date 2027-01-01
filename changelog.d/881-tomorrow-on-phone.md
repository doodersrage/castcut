### Fixed
- **"Start tomorrow in Short" works on phones (`#881`).** Reading `?tomorrow=1` and removing it from the address now lives in the shared Short hook used by both desktop and phone pages, so a phone opens a single new Short and a reload starts nothing.
