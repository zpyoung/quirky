`stripSentImagePromptMarkers` in `src/shared/native-chat-image-transcript-markers.ts` removes every `[Image #N]` marker from a sent message. If someone types `[Image #3]` themselves and the message holds two images, their own text disappears.

Change the function to `stripSentImagePromptMarkers(text, imageCount)`. It must remove only markers numbered 1 to `imageCount` and leave every other marker as typed. `imageCount` is required.

Update every caller so that it passes the number of `image-ref` blocks in the message the text came from. A message with no images must keep its typed markers. `checks/public.mjs` shows the basic cases. Change only files under `src/`.
