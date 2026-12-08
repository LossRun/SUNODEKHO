# DekhoSuno — AI-Assisted Architecture & Build Log (NIC 2.0)

- **Architecture & 4-Tier Failover**: Designed `api/chat.js` on Vercel Serverless Functions with automatic key/provider failover (`GROQ_API_KEY` -> `GROQ_API_KEY_2` -> `GOOGLE_API_KEY` -> `GOOGLE_API_KEY_2`), built-in `browser_search` / `google_search` + `code_interpreter` / `code_execution`, Whisper STT, and Gemini/Qwen vision.
- **Sarvam-Inspired Accessible UI**: Built zero-framework HTML/CSS/JS with Light (Alabaster `#F7F6F2`) & Dark (Ink `#0E0E10`) themes, 15-language onboarding, custom user-defined assistant naming, and senior-friendly typography (`Plus Jakarta Sans` + `Noto Sans Devanagari`).
- **Progressive Disclosure & Edge Privacy**: Implemented 3-step `inspect_system_capabilities` -> `list_saved_items` -> `get_full_item_details` memory lookup, local `Tesseract.js` WASM OCR with immediate `track.stop()` hardware shutoff, and local Web Audio RMS VAD gating.
