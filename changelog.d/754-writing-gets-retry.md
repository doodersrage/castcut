### Fixed
- **A Story clip left at "writing" gets a Retry (`#754`).** Uses an in-tab tracking set and `navigator.locks` (when available) without adding a stored field; asks first before retrying when another tab holds the lock or locks are unavailable.
