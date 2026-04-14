# Ad LP Personalizer

An AI-powered tool that takes an ad creative and a landing page URL,
and returns a personalized version of that page aligned with the ad's
message — applying CRO principles without rebuilding the page from scratch.

## How It Works

1. Upload your ad image and describe it (headline, offer, tone, CTA)
2. Paste your landing page URL
3. Get back the same page with hero copy, h1, CTA, and meta tags
   personalized to match your ad

## Tech Stack

- **Frontend:** Vite + React + TypeScript
- **Backend:** Node.js + Express
- **AI:** Cohere command-a-03-2025 (free tier)
- **Scraping:** axios + Cheerio
- **Validation:** Zod

## Setup

### Prerequisites
- Node.js 18+
- Free Cohere API key from [cohere.com](https://cohere.com)

### 1. Clone the repo

```bash
git clone https://github.com/your-username/ad-lp-personalizer.git
cd ad-lp-personalizer
```

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env
# Open .env and add your Cohere API key
node server.js
```

### 3. Frontend

```bash
cd frontend
npm install
npm run dev
```

Backend runs on http://localhost:3001
Frontend runs on http://localhost:5173

## Environment Variables

Create a `.env` file inside the `/backend` folder:
```bash
COHERE_API_KEY=your_key_here
PORT=3001
```

## Features

- Ad analysis agent extracts headline, CTA, tone, and offer type
- Landing page scraper identifies hero zones without touching CSS or layout
- Personalization agent rewrites only text nodes to match the ad message
- DOM integrity check ensures the page structure is never broken
- Hallucination guard skips rewrites if ad analysis is low confidence
- Live iframe preview of the personalized page
- Changes tab showing a zone-by-zone diff of what was modified
- One-click HTML download of the personalized page

## Project Structure

```text
ad-lp-personalizer/
├── backend/
│   ├── server.js         # Express API, both AI agents, scraper, patcher
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── App.tsx       # Main UI
│   │   ├── api.ts        # API calls
│   │   └── types.ts      # TypeScript types
│   ├── index.html
│   └── package.json
└── README.md
```

## Limitations

- Works best with publicly accessible, server-rendered landing pages
- Image analysis relies on the user's text description since free
  Cohere models do not support vision input
- Heavily JS-rendered or auth-gated pages may not scrape correctly
