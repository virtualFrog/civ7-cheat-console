# Cheat Console for Civilization VII

![Cheat Console](publishing/cover.jpg)

A cheat panel in the style of the game's own interface. Spawn units, hand out
resources and great works, and fix up your empire. Written for game version 1.5.1.

By nevi0.

## Features

- **Resources:** add any resource straight to your empire, or click tiles to place and clear them.
- **Units:** pick any unit of the current Age, then click tiles to spawn it. Filter by type and tier, and place 1, 3 or 5 per click.
- **Items:** grant great works and inventory items.
- **Empire:** gold, influence, science, culture and happiness; finish the current tech or civic, or learn all of this Age; start a celebration; attribute points and policy slots; reveal the map.
- **Units and settlements:** let a unit attack again in the same turn, by hand or after every attack, heal, restore movement, unlimited movement, commander XP; finish production, add population and resource slots; repair buildings and districts; upgrade a town to a city for free; claim all free tiles around them; remove a settlement.
- **Diplomacy:** improve or worsen relations with civilizations you have met, form alliances, declare war or make peace.
- **Map:** change terrain, biomes and features, or place towns, by clicking tiles.
- **Buildings and wonders:** place what the game allows right now, or anything of the current Age. Finished at once and free.
- **Disasters and discoveries:** start storms, floods and eruptions, or place discoveries. Tiles that work are highlighted.
- **Other civilizations:** give yields or units to anyone you have met. Remove any unit by clicking it.
- **Age progress:** add 10 points for all players. It comes as a Future Tech, with its usual rewards.
- **Autoplay:** let the computer play 1, 5 or 10 turns for you.
- **Every turn:** switches that heal all your units, finish production in all your cities or keep your gold at 10,000 or more.
- **Favourites:** click the star on a unit, resource or item to keep it at the top of its list.
- **Search:** find any resource, unit or item by name.
- **Panel:** drag it anywhere by its title, minimise it, or snap it to either side.

## Screenshots

![Map tab](publishing/screenshots/version-3/2-map.jpg)

![Diplomacy tab](publishing/screenshots/version-3/3-diplomacy.jpg)

More in [publishing/screenshots/version-3](publishing/screenshots/version-3).

## Use

Press **F2** in game, or click the wand button in the row at the top left.
When placing something, left-click tiles and right-click to stop.

## Install

Subscribe on the [Steam Workshop](https://steamcommunity.com/sharedfiles/filedetails/?id=3864304066), or install by hand:

1. Download the zip from the releases page.
2. Unzip it into `%LOCALAPPDATA%\Firaxis Games\Sid Meier's Civilization VII\Mods`.
3. Restart the game and check that Cheat Console is enabled under Add-Ons.

## Good to know

- Cheats change your game for good. The biggest ones, such as learning everything, autoplay, disasters and removing a settlement, first save it as "Cheat Console", unless you switch that off on the Empire tab. Save yourself before the others.
- Cheats are disabled in online multiplayer.
- Only units, buildings and wonders of the current Age are available, because the game does not load the others.
- "Any" buildings ignore most of the game's placement rules. The mod only checks the basics, such as terrain and free space.
- Floods need a river, eruptions a volcano, and each kind of storm its own kind of ground.
- Great works need a free slot in one of your buildings.
- Reset action swaps a unit that has attacked for an identical new one with the same health, because the game has no call to restore attacks. It does not work on commanders, units in an army or embarked units.
- The panel follows the language of the game: English, German, French, Spanish, Italian, Polish, Brazilian Portuguese, Russian, Japanese, Korean, Simplified and Traditional Chinese. Corrections to the files in `cheat-console/l10n` are welcome.
- Map editing keeps land as land and water as water, and leaves rivers, natural wonders and built-up tiles alone.
- A game patch can break individual cheats. The panel then shows an error message.

## Reporting a problem

Say what you clicked and which message the panel showed, and attach
`%LOCALAPPDATA%\Firaxis Games\Sid Meier's Civilization VII\Logs\UI.log`.
Check the log for personal details before you post it.

## Development

- `Install.ps1` copies the mod into the Mods folder.
- `Package.ps1` builds the zip in `dist`.
- `tests\Run-Tests.ps1` runs the panel against a mocked engine in Microsoft Edge. It reads unit and resource lists from your own copy of the game; pass `-GamePath` if it is not in the default Steam folder.

## Licence

MIT, see [LICENSE](LICENSE). This is an unofficial fan project, not affiliated
with or endorsed by Firaxis Games or 2K. It contains no game files.
