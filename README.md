# SSC Practice

Two practice apps that work the same way, behind one landing page. No install, no build.

| File | What it is |
|---|---|
| `index.html` | Landing page: Calculation or Equations |
| `calculation.html` | SSC Speed Calc: type the answer (squares, cubes, roots, triplets, tables, fractions, circles, compound interest) |
| `equations.html` | SSC Formula Recall: pick the right formula (399 questions, 7 topics, redrawn geometry figures) |
| `shared.css`, `shared.js` | The common look and the common engine used by both apps |

Keep all six files in the same folder.

## How both apps work
- Pick topics, then **Start session**. Questions come in random order and the clock runs until the last correct answer.
- **Pause**, **Skip**, **Show answer** and **End session** during a session.
- A question you reveal comes back later until you answer it cleanly. In Equations, a wrong pick also brings the question back.
- The summary shows total time, average per question, clean answers, a by-topic table, your slowest 10 and everything you missed.
- **Leaderboard** and recent sessions, ranked by fastest total or fastest per question.
- **View answers** on every topic. **Edit** there to delete or restore questions and add your own. Calculation also sets the question direction (forward, reverse, mixed or both) per topic; Equations lets you edit a question's text and options.
- **Add questions from a photo, PDF or text** (see below) and **Backup**.

## Add from a photo, PDF or text
This needs your own API key from Anthropic (Claude) or Google (Gemini).
1. Open the key box in the import card, choose the provider, paste the key and Save. Each provider keeps its own key and model name, and both apps share them.
2. Add photos or PDFs, or paste text, choose a topic (or let the AI pick), and press Make questions.
3. Check the drafts, untick any you don't want, and Add selected.

Calculation keeps only questions with a single numeric answer. Equations makes one multiple-choice question per formula.

The key is stored only in this browser and sent only to the provider you chose. Do not save it on a shared computer.
- **Claude**: each import is billed to your Anthropic API account, so use a key with a spending limit. Default model `claude-sonnet-5-5`.
- **Gemini**: a free key from Google AI Studio works, with low daily limits. On the free tier Google may use what you send to improve its products. The default model name `gemini-3.7-flash` was listed in Google's docs when this was written; model names change, so if it stops working, copy a current one from AI Studio into the Model box.

The model name is editable in case a provider retires it. The Gemini path has only been tested against a simulated reply, not a live key, so try one small page first.

## Host on GitHub Pages
1. Create a repository and upload all six files to the root of `main`.
2. **Settings → Pages**: Source "Deploy from a branch", branch `main`, folder `/ (root)`, save.
3. After a minute or two the site is live at `https://<your-username>.github.io/<repo-name>/`.

## Notes
- Progress, edits, added questions and the API key are saved in the browser (localStorage) for that site only. Use Backup to move your data to another browser (the API key is not part of a backup).
- Pinch and double-tap zoom are switched off. Keyboard zoom still works.
