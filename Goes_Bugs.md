# Goes UI bugs

These observations concern the sibling Goes checkout at `515d8d0`. I ran its TypeScript client in headless Edge with its own WebSocket server and isolated test data. Each reproduction starts from a fresh page unless noted. The links refer to that checkout.

## Pending moves outlive the position that offered them

### 1. A new game inherits a stone choice and can fail to render

1. Enter `tl 1-11 2-11`, then `new`. Click the center of the 9×9 board. Leave the two color choices open.
2. Enter `new` again. The choices are still there. Choosing a color plays the first move of the new game without selecting a site in it.
3. Repeat from a fresh page. With the choices open, enter `preset 3x3_go_fpo`, then `new`. Rendering throws a `TypeError` because the old site has no entry in the smaller board's legal moves.

A game change should cancel the pending selection. [Game registration](../Goes/src/renderer.ts#L3368) replaces the active game while [the chooser](../Goes/src/renderer.ts#L1688) still reads the renderer's old `pendingPos`.

### 2. The stone chooser can commit a move while reviewing history

1. Use the same two-color turn list. Start a game, play one stone, then select a different site without choosing its color.
2. Step back one ply. The counter now reads `0/1`. Select a color.

The live game advances to `2/2`. A normal board click at a past ply cannot do this. [The pending-choice branch](../Goes/src/renderer.ts#L3208) commits before the check for the live ply. Changing the viewed position should cancel the old choice.

## Views that keep showing stale state

### 3. Chat can display a different game from the one receiving messages

1. In **Status → View Chat**, send a local note and note the game ID.
2. Run `new` from the command input with Chat open. Chat still shows the first ID and note.
3. Send a second note. The log changes to the second game while the heading keeps the first ID. Go Up and reopen Chat to see the correct ID.
4. Run `swl <first game ID>` with Chat open. The discrepancy works in the other direction too.

Sending should always target the game named by Chat. [Chat setup](../Goes/src/renderer.ts#L2335) builds the header on navigation. [Command switches](../Goes/src/renderer.ts#L3514) change the active game without rebuilding that header. [Send](../Goes/src/renderer.ts#L2419) uses the active game. This reproduction used local games.

### 4. A background resignation leaves an active entry on screen

1. Start a two-player online game. Switch to a local game and open **Game Records → Active Online Games**.
2. Have the opponent resign in the online game. Keep the list in view.

The client received `game/resign` and moved the record to Finished, yet the button remained in Active until the panel was revisited. [The resignation handler](../Goes/src/renderer.ts#L4101) refreshes the UI only when that game is selected. A visible directory needs updates for every game it lists.

### 5. Account can show a login form after successful login

Open **Account** while signed out. Run `register <new-name> <password>` from the command input. The command reports success while Account still offers **Log in** and **Register**. Reopening Account shows the correct username and **Log out**. [Authentication](../Goes/src/renderer.ts#L3938) should refresh the [account view](../Goes/src/renderer.ts#L2267) when the session changes, including changes initiated by commands.

## Input and navigation

### 6. The board editor allows commands behind the modal

Play a move. Enter `board` in the command input. Without clicking anywhere, type `new` and press Enter. The editor remains visible, yet the board changes from `1/1` to `0/0`. The command input kept keyboard focus. [The overlay](../Goes/index.html#L76) blocks pointer events, while [the command listener](../Goes/src/renderer.ts#L1407) still receives Enter. Modal interaction should be confined to the editor until it closes.

### 7. Returning to Chat loses an unsent draft

Type a message and hide then reopen the panel. The draft survives. Now use **Up** followed by **Back**. The same game's textarea is empty. [Re-entering Chat](../Goes/src/renderer.ts#L1227) recreates the input. A resize or an incoming chat message alone preserved the text in testing.

### 8. The ply counter can cover the jump-to-end button

At 700×780 or 768×1024 CSS pixels, dock the side panel, play one stone and step back. Click the center of the far-right jump-to-end control. Browser hit testing returned `#ply-num` in both cases. Its box overlapped the button by 23 and 22 pixels respectively. [The absolutely positioned counter](../Goes/index.html#L293) needs space reserved in the control row.

### 9. Resizing discards an unfinished projection edit

In **Status → Viewport → Configure**, replace the first matrix entry with `0.763` and leave the caret in the field. Resize from 1366×768 to 1340×768 before pressing Enter. The field reverted to `1` and lost focus, even though the panel remained docked throughout. [The viewport renderer](../Goes/src/renderer.ts#L2965) rebuilds the controls from the last committed matrix on every render.

### 10. Finished games still offer withdrawal

Run `mpl 1` and `new`, place a stone to end the game, then step back to `0/1`. **Withdraw** and **WCD** are both enabled. Clicking either reports “Cannot withdraw moves from a finished game”. [The control bar](../Goes/src/renderer.ts#L1721) checks ply counts while [the action](../Goes/src/renderer.ts#L3383) additionally checks for a finished game. Both should use the same eligibility rule.

### 11. Send stays enabled in finished online games

After an opponent resigns, reopen the match through **Finished Online Games → Status → View Chat**. The log is still available. Enter text and click **Send**. The client reports “Chat failed: Cannot send messages in a finished game”. [The server](../Goes/server/src/onlineGameManager.ts#L514) intentionally permits chat only in active games. [The client](../Goes/src/renderer.ts#L2335) always builds the composer. The history can stay readable while the composer is disabled or hidden.
