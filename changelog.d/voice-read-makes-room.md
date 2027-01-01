### Fixed
- **A talking clip's kept voice has a better second chance when the graphics card is full.** ComfyUI can keep the last picture's model loaded. The voice engine then ran out of memory on both tries, and the clip was made without the line read in that voice. ComfyUI's models are now freed before the second try, if it has no jobs. While it has one, the line is tried again without that.
