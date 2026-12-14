# Planted rebuild: Field Notes

Private, family-only plant gallery and care journal. Local/LAN, no login, subscription, public deployment or push notifications. Use GPT-6.2 Astra at extra high. No OpenSpec. Keep Spring Boot domain behavior and Next.js presentation separate in the same repo behind a tested API. Preserve main, the original dirty checkout and live data; use an isolated branch/worktree.

## First build: one complete update loop

From the gallery, open an existing plant, log Watered in one tap or submit a photo, text, or dictated note (individually or combined), and find a successful update once in the journal. Do not require a photo. A pending or failed submission is not history. A failed draft can be retried or dismissed with the X; dismissal persists across reloads and never changes saved history, photos, or reminders. Users can navigate away during processing and retry without reentering inputs. Basic factual actions work without OpenAI.

- On phones, **Take photo** (fresh camera capture, rear-camera preference) is the first and primary attachment action every time; **Choose photo** (saved image) is secondary. Opening Add update never launches the camera or keyboard; tap the note field to type or dictate. Either can be reviewed and saved explicitly; cancelling capture or the picker preserves the current draft. Desktop retains its file picker.
- A factual watering/fertilizing record and its next-reminder adjustment commit together. Undo reverses both; start around five seconds, with a way to correct accidental records after the toast.
- An analysis-dependent update receives a durable pending receipt immediately. Stage uploaded media and analysis. Publish care history, asset references, and suggestion state only after every required step succeeds. On failure, roll back all visible changes; retain an isolated private input draft for retry. Do not imply a completed external request can be undone. Retry temporary failures with a bounded delay and recover after restart without duplicating entries or creating side effects twice.
- AI can receive the relevant photo or note. The plant journal and originals stay on the host. Suggestions are labeled, conditional, and actionable, informed by photo, notes and relevant history. Cover watering, light or other distress when supported. Dismissal never logs care or changes reminders. Owners can confirm or correct a suggested species during intake or through Edit details in the journal. Logging care or adding a journal update never changes plant identity.

## Protection and local operation

One Docker Compose startup, one host and shared database, responsive desktop and phone access over private Wi-Fi. Built-in in-app microphone needs locally trusted HTTPS on the phone; system keyboard dictation is a fallback. No exposure outside the home network. Carry over existing plants, photos and care history. Automate local database and image backups with one-week retention. Verify an isolated restore (rows, references, image bytes and readback), then test migrations only on copies; isolate DB, queue, volumes, storage, ports and any worker inputs. Never send the restored household's data to AI during testing. Test with sample fixtures/fake AI.

## Approved visual and usability decisions

- Calm Field Notes light theme; ample photos and fast image loading. Desktop plant navigation can collapse to a slim rail to widen the gallery and journal, and stays collapsed as you move between those views; mobile has one large photo per row and Gallery/Reminders bottom navigation. Cards show name and room; scientific details belong on the plant page. Serif heading/sans UI is provisional; palette remains open. No rigid photo-versus-advice ordering required on phone.
- One search across room, name, species and genus plus room filters. Full-screen photo viewer with older photos swipeable, separate from the care timeline.
- Reminders separate Past due, Today and Coming up. Restrained color plus clear labels. Action-specific Log check/Log watering vs Snooze. Clear all overdue next to + Reminder, with Undo, no care log or future schedule changes. Hide the clear button and Past due section at zero.
- Window Light Frame Mode is one tap from gallery. Full-bleed latest photo only per plant, discreet caption, rotates every ten minutes, see-through Next button with visible rim and arrow; Right Arrow on desktop. No dashboard, countdown or push alerts.
- Approved mockups: Field Notes gallery and journal, Care Reminders, and the final Window Light frame with translucent Next.

## Pass/fail gates

1. The isolated restored copy has existing data and matching photo files; the old app still runs against an isolated test environment without using live writes.
2. With AI down, one-tap Watered is recorded once, changes only its corresponding reminder, and can be undone; duplicate request does not create a duplicate care entry.
3. Analysis submission returns pending; success shows one journal entry. Force a failure after partial work and verify no committed changes. Retrying keeps inputs; restarting recovers without duplicates.
4. Verify desktop and narrow/mobile browser layouts and LAN reachability. Report simulated testing separately from a physical phone opening the host URL over Wi-Fi. On a real phone over Wi-Fi, verify taking a fresh camera photo, choosing a saved photo, cancelling without losing a note or prior attachment, and saving only after tapping Save update. Browser file injection does not verify native camera access or microphone permissions.
5. Finish broader reminders, Frame Mode, and other approved surfaces after this first slice unless already covered. Dark mode and push notifications remain deferred. No merge, push, or live migration as part of this slice.
