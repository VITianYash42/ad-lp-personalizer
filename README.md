# Ad LP Personalizer

## Setup

### 0. Run Both Apps Together (recommended)
cd .
npm install
npm run dev

### 1. Backend
cd backend
npm install
cp .env.example .env
# Add your Cohere API key to .env (free at cohere.com)
node server.js

### 2. Frontend
cd frontend
npm install
npm run dev

Backend runs on http://localhost:3001
Frontend runs on http://localhost:5173
