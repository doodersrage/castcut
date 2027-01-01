### Fixed
- **A Scene run uses a Cast's kept voice again.** A voice kept before Castcut recorded whose files are whose was refused for as long as anything was rendering, and in a run something always is. The clip was then made without it and could say other words or gibberish. The run's log said "this account can't use the voice sample".
- **A line with a pause after its first word is no longer cut off.** "Well, … here we go again." was taken for a line said twice, made again, and then ended after "Well,". A clip that already ends too early keeps its end: make the clip again, or move its end in Cut.
- **A shot without a line no longer keeps a clip that talks when the next try can't start.** The film shows the still instead, and the run says why.
