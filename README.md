# <img src="public/brand/novel-editor-mark-small.svg" alt="" width="28" height="28"> NovelWriter

A desktop app for writing novels, with an optional AI assistant that discusses your draft, flags possible inconsistencies, and points you to the passages behind its feedback.

The screenshots below show the Linux desktop app with the bundled sample story, *The Ferryman’s Debt*.

## Download

**Linux support added (December 4, 2026):** NovelWriter v0.1.0 now lists Linux x64 downloads alongside macOS and Windows, with AppImage and Debian (.deb) packages for Linux users.

| Platform | Download |
| --- | --- |
| macOS · Apple Silicon | [Mac app ZIP](https://github.com/NemoVonNirgend/NovelWriter/releases/download/v0.1.0/Novel-Editor-0.1.0-macOS-arm64.zip) |
| Windows x64 | [Installer](https://github.com/NemoVonNirgend/NovelWriter/releases/download/v0.1.0/Novel-Editor-0.1.0-windows-x64-setup.exe) · [Standalone EXE](https://github.com/NemoVonNirgend/NovelWriter/releases/download/v0.1.0/Novel-Editor-0.1.0-windows-x64-portable.exe) |
| Linux x64 | [AppImage](https://github.com/NemoVonNirgend/NovelWriter/releases/download/v0.1.0/Novel-Editor-0.1.0-linux-x64.AppImage) · [Debian package](https://github.com/NemoVonNirgend/NovelWriter/releases/download/v0.1.0/Novel-Editor-0.1.0-linux-x64.deb) |

The downloads are named **Novel Editor**. [Release notes and install details](https://github.com/NemoVonNirgend/NovelWriter/releases/latest)

## AI assistant

- **Chat about your book.** Brainstorm, ask about a passage, or get help with a stuck scene. Follow answers back to exact quotes.
- **Review scenes and chapters.** Check continuity, what characters know, the pacing of reveals, and whether plot threads pay off.
- **Revise selected text.** Find alternate words, tighten a passage, add subtext, or make a line clearer. Edit, accept, or skip suggestions.
- **Keep story notes up to date.** Get scene and chapter summaries and story bible updates as you revise.
- **Choose your AI.** Connect services like Anthropic, OpenAI, Gemini, or OpenRouter, or use Ollama or LM Studio on your computer. Choose models by task, estimate costs, and turn AI on or off per book.
- **Manage the conversation.** Edit, retry, delete, or restore messages. Summarize long chats. Use web research with a connected Z.ai Coding Plan account.

## Writing and proofreading

- **Write in chapters and scenes.** Drag to reorder them, split or join scenes, and preview turning a heading into a new chapter.
- **Edit and navigate.** Format text, insert special characters, and use smart punctuation. Find and replace in a scene, search the book offline, and leave private comments.

  ![The manuscript editor with the chapter and scene list, a highlighted passage, and its linked author comment](docs/screenshots/manuscript-editor.jpg)

- **Set up your writing view.** Adjust fonts, page width, and spacing. Use focus mode, typewriter scrolling, high contrast, read-only view, or read-aloud where supported.
- **Proofread offline.** Check grammar in English and spelling in English, Spanish, French, or Russian. Spot unusual wording and inconsistent names. Add spellings and exceptions per book.
- **Get a second pass.** Use AI proofreading after saves or check several scenes on demand. Apply the line edits you choose.

## Story planning

- **Outline on scene cards.** Give scenes a summary, point of view, status, color, and target length. Reorder cards and filter by status.

  ![The outline in list view showing scene synopses, color labels, draft and revision statuses, and a word target](docs/screenshots/scene-outline.jpg)

- **Build a story bible.** Track characters, places, groups, and objects with links to your draft. Reuse lorebooks across a series.
- **Map the plot.** Put planned and written events on a timeline, track setups and payoffs, and save open questions. Start with a three-act outline, Save the Cat, or the Hero’s Journey.

  ![The story timeline beside the manuscript with events that link back to their source scenes](docs/screenshots/story-timeline.jpg)

- **Keep references close.** Import notes and research, keep earlier versions, and point the assistant to a specific character, scene, or reference.

## Books, goals, and backups

- **Manage your library.** Search your books, add covers, group them into series, and pick up where you left off.

  ![The library showing the sample manuscript, its word and scene counts, and the Continue writing button](docs/screenshots/library.jpg)

- **Track your writing.** Set daily and book-length goals, time focus sessions, and export progress as CSV. See word counts, dialogue, sentence lengths, and repeated phrases.
- **Recover earlier work.** Use autosave, automatic backups, and scene history. Compare the current draft with a snapshot, restore deleted scenes, or recover unsaved writing.

## Import and export

- **Bring in a draft.** Import Word prose, Markdown, or plain text. Preview the chapters and scenes before adding them.
- **Work with an editor.** Bring back comments and tracked changes from a NovelWriter Word export. Choose which edits to apply.
- **Share your book.** Export Word reading copies, submission-ready Word manuscripts, Markdown, EPUB with a cover, or pages to print or save as PDF. Add a dedication, copyright page, or author bio.

  ![The Word reading-copy export dialog showing book metadata and scene separator options](docs/screenshots/reading-copy-export.jpg)

- **Move the full project.** Export a copy with your manuscript, story notes, and saved scene history.

[MIT License](LICENSE)
