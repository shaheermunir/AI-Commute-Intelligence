# Commute AI Agent Instructions

You are currently working on **AI Commute Intelligence** (Basecamp), a Next.js 15 app router application designed to serve as a strategic command center for commute vectors.

## Core Features & Stack
- **Framework & Routing**: Next.js 15 App Router
- **Styling UI**: Tailwind CSS, shadcn/ui, motion (framer-motion). The design is highly distinctive, tactical, "command-center" style (sans-serif, black weight typography, very structured bento-grids, italicized large headers).
- **Maps**: Uses `@vis.gl/react-google-maps` for routing and maps. Ensure the map does not repeatedly re-render bounding boxes by stabilizing coordinate references.
- **AI Integration**: Uses `@google/genai` with `gemini-3-flash-preview` to simulate real-time traffic intelligence. Output is *strictly JSON* injected into Firestore.
- **Database**: Firebase Firestore. Ensure you strictly use the error handlers from `@/lib/firebase-error`.
- **Primary Data Models**:
   - `routes`: Saved user commute profiles (contains start and end locations, departure preferences).
   - `alerts`: AI-generated intel simulating real-time traffic status, delay times, incidents, and alternatives for those routes.

## Design Guidelines
When updating this interface, adhere to the "Tactical Command Center" aesthetic:
- **Typography**: Heavily rely on `font-black`, `uppercase`, and `tracking-widest` or `tracking-tighter` for microcopy and headers.
- **Colors**: Slate backgrounds (`bg-slate-950` or `bg-[#F4F5F7]`), with high-contrast accents like Indigo, Emerald, Amber, and Rose for situational status.
- **Spacing**: Use large, organic padding (e.g., `p-8 md:p-12`) combined with aggressive border radius (`rounded-[32px]`, `rounded-[48px]`).
- **Interactive States**: Add smooth layout transitions using `motion` and `hover:scale-105 active:scale-95`.

## System Mechanics
To "refresh" intelligence, the `runEvaluation` function simulates AI gathering traffic scenarios based on the user's saved `routes`. Remember to respect `selectedAlert` and state management so the Command Center view syncs with the currently selected incident.
