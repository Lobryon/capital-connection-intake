# Capital Connection — Intake Form Deployment Guide

This folder is a complete, ready-to-deploy project. It contains the
intake form (`pages/index.jsx`) and a secure server-side function
(`pages/api/lender-data.js`) that fetches live lender data from Airtable
without ever exposing the Airtable token to the browser.

Follow these steps in order. None of them require coding — just
account creation and clicking through a few setup screens.

---

## Step 1 — Generate the Airtable token

1. Go to https://airtable.com/create/tokens (you'll need to be logged
   into your Airtable account).
2. Click **Create new token**.
3. Name it something like `Capital Connection Intake — read only`.
4. Under **Scopes**, add: `data.records:read` and `schema.bases:read`.
   (Read-only — this token should never need write access.)
5. Under **Access**, choose **Add a base** and select
   **Capital Connection — Lenders** specifically. Do NOT grant access
   to your whole Airtable account — scoping to just this one base
   limits the damage if the token is ever leaked.
6. Click **Create token**. Airtable will show you the token value
   exactly once — copy it somewhere safe right now (a password
   manager is ideal). You'll paste it into Vercel in Step 4.

---

## Step 2 — Create a GitHub account and repository

1. Go to https://github.com/signup and create a free account.
2. Once logged in, click the **+** in the top right → **New repository**.
3. Name it `capital-connection-intake`. Keep it **Private** (this repo
   will contain your Airtable base ID and internal field names — not
   secret exactly, but no reason to make it public).
4. Don't initialize with a README — leave all the checkboxes
   unchecked, since we already have files. Click **Create repository**.
5. GitHub will show you a page with commands. You won't need most of
   them — Step 3 below covers what to actually run.

---

## Step 3 — Push this project to GitHub

If you have a terminal available (Mac: Terminal app; Windows: Git Bash
or PowerShell with Git installed), run these commands from inside this
project folder:

```
git init
git add .
git commit -m "Initial commit — Capital Connection intake form"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/capital-connection-intake.git
git push -u origin main
```

Replace `YOUR_USERNAME` with your actual GitHub username. GitHub will
prompt you to log in (it may ask you to create a "personal access
token" as your password — GitHub will walk you through that if so).

If this step feels like too much, you can also drag-and-drop the
project folder directly into GitHub's web uploader from the repository
page ("uploading an existing file" link), though the command-line path
is more reliable for a project with this many files.

---

## Step 4 — Connect the repo to Vercel and deploy

1. Go to https://vercel.com/signup and sign up using **Continue with
   GitHub** — this links the two accounts automatically.
2. Click **Add New... → Project**.
3. Find `capital-connection-intake` in the list and click **Import**.
4. Vercel will auto-detect this as a Next.js project — leave the
   default build settings as-is.
5. Before clicking Deploy, expand **Environment Variables** and add:
   - **Name:** `AIRTABLE_TOKEN`
   - **Value:** (paste the token you generated in Step 1)
   - Leave it scoped to all environments (Production/Preview/Development).
6. Click **Deploy**. Vercel will build and deploy automatically —
   this takes about a minute.
7. Once it's done, Vercel gives you a live URL like
   `capital-connection-intake.vercel.app`. That's your live, working
   intake form, pulling real-time data from Airtable.

---

## Step 5 — Test it

- Visit the URL Vercel gives you — that's the **borrower view**.
- Visit the same URL with `?view=internal` added to the end (e.g.
  `capital-connection-intake.vercel.app/?view=internal`) — that's the
  **LO/internal view** with ranked matches, scores, and lender contact
  info. Don't share this link with borrowers.
- Run through the form a couple of times with different scenarios
  (a purchase, a cash-out refinance) and confirm the results look
  right.

---

## After this is live

- Every time you or I update lender data in Airtable, the form picks
  it up automatically within about 5 minutes (the API caches briefly
  to avoid hammering Airtable on every page load) — no redeploy needed.
- If we update the actual code (the form's questions or matching
  logic), that requires pushing a new commit to GitHub, which Vercel
  will automatically redeploy.
- When you're ready to put this on a real subdomain like
  `apply.capconnectnow.com` instead of the default Vercel URL, that's
  a quick DNS change — let me know and I'll walk you through it.

## If something breaks

The most common issue is a typo or expired Airtable token. If the form
shows "We hit a snag loading lender data," check:
1. Is the `AIRTABLE_TOKEN` environment variable still set correctly in
   Vercel's project settings (Settings → Environment Variables)?
2. Has the token expired or been revoked in Airtable?
3. Does the token still have access to the "Capital Connection —
   Lenders" base?

If you regenerate the token, update it in Vercel's environment
variables and redeploy (Vercel → your project → Deployments → click
the "..." menu on the latest deployment → Redeploy).
