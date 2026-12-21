# Desktop

Open Desktop above Inbox in the sidebar, from the Server menu or from the command palette. Add sections, Apps, channels, Tasks, documents, Canvases and saved table Views. Adding the same Task twice opens two windows on the same Task. Moving or closing windows never edits the Task.

Use the hand to pan, the pointer to select and a window header to drag. Double-click a header to focus a window. Drag the MiniMap to navigate or scroll over it to zoom. Zooming out shows summaries and keeps the underlying windows mounted. Press **?** on the desktop for shortcuts. Inside a window, the application handles its own input.

- **Personal layout** saves automatically per Account and Space on this Server. Another tab with an older revision cannot overwrite it. Reload to get the latest saved layout.
- **Copy layout link** copies a snapshot. Recipients open their own authorized windows. A shared layout leaves their personal layout intact.
- **Save as Canvas** creates a Data Canvas in the active Space for people with Manage data. Anyone who can read that Canvas can see the numbered frames and their positions. Move frames in Data, then use **Open in Desktop** on the Canvas toolbar. Task and table View cards also open as windows.
- **Arrange with Zug** uses the model selected for Arrange Desktop in Providers. It receives the prompt and up to 60 window names shown by the picker. The model selects indexes. The client resolves all destinations from its authorized catalog.

The Client opens up to 12 windows in the current Server. Switch Servers using the existing Server switcher. Each Server keeps its own layouts. Shared links and Canvas frames carry salted fingerprints of resource keys. They never include credentials, names or executable URLs. The destination API checks access on every request.

## Talk to Zug

Choose **Voice** beside the floating Zug button. With a model connected, each spoken or typed request goes to **My agent**. Your first request starts a thread in your personal conversation. Choose **Resume last chat** before the first request to continue your most recent Desktop thread in this Space instead. You start in Ask first either way. Click **My agent ↗** to read the conversation. RU and EN switch the speech language. The keyboard button also works when microphone access is unavailable.

Try “Open Tasks on the left and Chat on the right”, then “Switch the task board to List”. Or say “Открой задачи слева, а чат справа” and “Покажи все окна”. Zug can find, open, move, resize and close windows, pan, zoom and undo layout changes. The model sees titles, positions and resource IDs when it inspects the layout. For a Task, table View, document, Canvas or App, the Agent can use the corresponding Server tools if permitted. The Zug pointer marks a target before a click or text edit in a window. Select the latest action to expand the five most recent tool calls and their status.

- **Ask first** starts each session. Approve a window to share its visible text and controls. Zug can scroll, switch tabs and fill search inputs. The panel asks before other clicks and text edits. Declining or letting a prompt expire stops the current request and keeps Voice open.
- **Full access** lets My agent read and operate supported windows on this Desktop as you without further prompts. That includes actions that can send messages or delete data. Click **Enable full access** to confirm. Choose **Ask first** to revoke it immediately. Pausing, switching languages or ending Voice also resets Full access.

These modes apply only to windows in the current Desktop tab. The Agent’s Server tools, including tools for editing Tasks and Data, keep their own permissions.

For websites, open **Browser**, choose a Cloud Browser profile and use **Share with agent** before the next request. **Stop sharing** revokes that profile for future Runs. Closing Voice does not change the Browser sharing setting.

With browser recognition the microphone stays available during a Run for “Cancel” or “Отмена” to interrupt it, and “Stop” or “Стоп” to end Voice. Other phrases during a Run are ignored. The browser may process audio online. The panel shows progress and the written reply without reading it aloud. The **Interrupt** button stops the current request. Press Escape on the canvas or choose **Stop** to end Voice. Hiding the tab or changing Spaces ends the session. Stopping a running turn requests cancellation. Actions already taken remain in effect.

Choose **Server mic** to pause browser recognition and record one command. Click **Transcribe**, check the text, then send it. Only the text goes to My agent. Server mic uses the same speech provider as **Transcribe** in Chat. It sends audio to the Server for recognition and creates no audio attachment. Click the microphone to return to browser recognition.

Voice needs Use agents permission and an active personal Agent in this Space. The panel shows the model selected for the conversation. If there is no selection, Voice uses the Agent’s model, then the Server default. Without a model, basic layout commands work locally. **Arrange Desktop** in Models is only used by the window picker.
