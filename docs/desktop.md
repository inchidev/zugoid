# Desktop

Open Desktop above Inbox in the sidebar, from the Server menu or from the command palette. Add sections, Apps, channels, Tasks and saved table Views. Adding the same Task twice opens two windows on the same Task. Moving or closing windows never edits the Task.

Use the hand to pan, the pointer to select and a window header to drag. Double-click a header to focus a window. Drag the MiniMap to navigate or scroll over it to zoom. Zooming out shows summaries and keeps the underlying windows mounted. Press **?** on the desktop for shortcuts. Inside a window, the application handles its own input.

- **Personal layout** saves automatically per Account and Space on this Server. Another tab with an older revision cannot overwrite it. Reload to get the latest saved layout.
- **Copy layout link** copies a snapshot. Recipients open their own authorized windows. A shared layout leaves their personal layout intact.
- **Save as Canvas** creates a Data Canvas in the active Space for people with Manage data. Anyone who can read that Canvas can see the numbered frames and their positions. Move frames in Data, then use **Open in Desktop** on the Canvas toolbar. Task and table View cards also open as windows.
- **Arrange with Zug** uses the model selected for Arrange Desktop in Providers. It receives the prompt and up to 60 window names shown by the picker. The model selects indexes. The client resolves all destinations from its authorized catalog.

The Client opens up to 12 windows in the current Server. Switch Servers using the existing Server switcher. Each Server keeps its own layouts. Shared links and Canvas frames carry salted fingerprints of resource keys. They never include credentials, names or executable URLs. The destination API checks access on every request.

## Talk to Zug

Choose **Voice** next to the floating Zug button to start listening. Switch between RU and EN in the bottom panel. Try “Open Tasks and Chat”, “Move it left”, “Make it bigger”, “Arrange windows” and “Undo”. You can also say “Открой задачи слева, а чат справа”, “Перемести его вниз” or “Покажи все окна”. Zug speaks its reply when speech synthesis is available, then listens again. Say “Stop” or “Стоп”, press Escape on the canvas or choose **Stop** to end the session. Hiding the tab or switching Spaces ends it too.

Voice requires Use agents permission. Your browser handles speech recognition and may send audio to its speech service. Use the keyboard button to type a command. The input also appears if speech recognition is unavailable or microphone access is denied. The microphone in the regular chat composer records a voice message.

Common window commands run in the Client. For free-form questions or requests, the Server uses **Arrange Desktop** in **Server settings → Models → Defaults**. The model receives the request, up to three previous turns in this session, up to 60 available titles and indexes of the open and focused windows. It receives no window contents. Zug can control the current Desktop layout only. Closing a window leaves its contents intact.
