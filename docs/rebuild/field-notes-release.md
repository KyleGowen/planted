# Field Notes rebuild

Field Notes is Planted’s home on this branch. This is a no-login web app for a trusted household LAN, not an internet service. Do not port-forward it. Keep the original app and its data intact until you explicitly choose to switch.

## What to try

- **Gallery:** search plant names, rooms, genus, and species in one box. Filter by room. Tap **Watered** without waiting on AI. On desktop, the slim handle on the divider between “Planted” and “Plant gallery” expands the main pane. Phone navigation stays at the bottom.
- **Add plant:** take or choose a photo, confirm or correct the suggestion, name the plant, and save. Manual species entry works if identification is unavailable. Later updates never silently re-identify a saved plant.
- **Plant journal:** choose **Edit details** to update the name, room, and your own description without changing care history or plant identity. View the whole latest photograph and open it to swipe through older images. Log watering or fertilizer separately from an observation. You can take a fresh photo, attach a saved image, or submit a text-only note. Your phone’s keyboard dictation works in the note field. In-app microphone access is not enabled over ordinary home-network HTTP.
- **Updates:** pending updates are not history. Retry a failed update with the same input, or dismiss it. Advice is separate from history; dismiss it without changing care or schedule a check without claiming you did any care. The journal offers correction for the latest reversible factual entries after quick Undo expires.
- **Reminders:** overdue, today, and upcoming are distinct. Log the named task, snooze, add a dated reminder, or clear only overdue occurrences and Undo. No push notifications.
- **Frame Mode:** one latest actual photo per plant, ten minutes per image, with a translucent Next button. It fills the screen and uses a small local image analysis to favor the plant when cropping. It adapts to rotation and uses a centered crop if analysis is unavailable. Originals and journal photos stay unchanged. Use **Back** in the top-left corner to return to the gallery, or Escape on desktop. Right Arrow advances to the next photo. Closing the tab, locking the device, or the OS turning off the screen isn’t part of the slideshow contract.

## Verification

Do not run synthetic tests against household data. The fixture browser script and advice smoke test reject a non-fixture gallery. The photo presentation test intercepts its own API/photo requests. The backend regression gate makes a fresh synthetic database and checks rollback, retry and process restart. The archived-data browser check is read-only and blocks nonlocal requests. Rehearse migration and backup restore with the separate Compose project as documented in the [local operations guide](local-operations.md). For the integrated fixture browser pass, build the frontend with `PLANTED_API_PROXY_ORIGIN=http://127.0.0.1:28081` and run `bash scripts/verify-field-notes-demo.sh`. This starts a disposable database, lists, camera/update flows, slideshow/viewer, and AI-action tests, then removes only the services and database it created.

A physical-phone check previously verified camera capture, one committed entry and updated gallery image on Wi-Fi. Browser simulation does not verify operating-system keyboard dictation, device screen wake behavior or a real paid AI call. The production AI request format is exercised against a loopback mock; do not submit private plant data or spend API credits during the rehearsal.
