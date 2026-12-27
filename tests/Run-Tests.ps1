# Runs the panel against a mocked engine in headless Microsoft Edge.
param([string]$GamePath = "${env:ProgramFiles(x86)}\Steam\steamapps\common\Sid Meier's Civilization VII")
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:TEMP 'cheat-console-tests'
New-Item -ItemType Directory -Force $dir | Out-Null
$game = Join-Path $GamePath 'Base\modules'
if (-not (Test-Path -LiteralPath $game)) { throw "Game not found at $GamePath. Pass -GamePath." }
$fonts = ([Uri](Join-Path $game 'core\fonts')).AbsoluteUri.Replace("'", '%27')
$modJs = [IO.File]::ReadAllText((Join-Path (Split-Path $PSScriptRoot) 'cheat-console\ui\cheat-console.js'))

function Get-Rows($files, $table, $key) {
  $seen = @{}; $out = @()
  foreach ($f in $files) {
    [xml]$x = [IO.File]::ReadAllText($f)
    foreach ($t in $x.GetElementsByTagName($table)) {
      foreach ($r in $t.ChildNodes) {
        if ($r.NodeType -ne 'Element' -or $r.LocalName -ne 'Row') { continue }
        $id = $r.GetAttribute($key)
        if (-not $id -or $seen[$id]) { continue }
        $seen[$id] = 1
        $o = @{}; foreach ($a in $r.Attributes) { $o[$a.Name] = $a.Value }
        if ($o.Tier) { $o.Tier = [int]$o.Tier }
        $o['$hash'] = $id
        $out += $o
      }
    }
  }
  , $out
}
$xml = Get-ChildItem "$game\base-standard\data", "$game\age-antiquity\data" -Recurse -Filter *.xml | ForEach-Object FullName
$res = Get-Rows ($xml | Where-Object { $_ -match 'resources' }) 'Resources' 'ResourceType'
$units = Get-Rows ($xml | Where-Object { $_ -match 'units' }) 'Units' 'UnitType'
# units.xml of Antiquity and Exploration deletes these three
$units = @($units | Where-Object { $_.UnitType -notmatch 'CARRIER_COMMANDER|SQUADRON_COMMANDER|AERODROME_COMMANDER' })
$gw = Get-Rows ($xml | Where-Object { $_ -match 'great-?works' }) 'GreatWorks' 'GreatWorkType'
"rows: resources=$($res.Count) units=$($units.Count) greatworks=$($gw.Count)"
$data = @{ Resources = $res; Units = $units; GreatWorks = $gw } | ConvertTo-Json -Depth 5 -Compress

# Texts of the mod, and the game's own names, in every language.
$modText = @{}; $gameText = @{}
$allXml = Get-ChildItem "$game\base-standard\data", "$game\age-antiquity\data", "$game\age-exploration\data", "$game\age-modern\data" -Recurse -Filter *.xml | ForEach-Object FullName
$allRes = Get-Rows ($allXml | Where-Object { $_ -match 'resources' }) 'Resources' 'ResourceType'
$allUnits = Get-Rows ($allXml | Where-Object { $_ -match 'units' }) 'Units' 'UnitType'
$wanted = @{}; foreach ($o in @($allRes) + @($allUnits)) { if ($o.Name) { $wanted[$o.Name] = 1 } }
foreach ($c in 'BONUS', 'CITY', 'EMPIRE', 'FACTORY', 'TREASURE') { $wanted["LOC_RESOURCECLASS_${c}_NAME"] = 1 }
foreach ($c in 'CODEX', 'RELIC', 'ARTIFACT') { $wanted["LOC_GREATWORK_${c}_NAME"] = 1 }
function Read-Texts($files, $filter) {
  $h = @{}
  foreach ($f in $files) {
    [xml]$x = [IO.File]::ReadAllText($f)
    foreach ($n in $x.SelectNodes('/Database/*/*[@Tag]')) { $tag = $n.GetAttribute('Tag'); if (-not $filter -or $filter[$tag]) { $h[$tag] = ([string]$n.Text).Split('|')[0] } }
  }
  $h
}
$modDir = Join-Path (Split-Path $PSScriptRoot) 'cheat-console'
$modText['en_us'] = Read-Texts "$modDir\text\en_us\ModuleText.xml"
$modules = 'base-standard', 'age-antiquity', 'age-exploration', 'age-modern'
$gameText['en_us'] = Read-Texts ($modules | ForEach-Object { Get-ChildItem "$game\$_\text\en_us" -Recurse -Filter *.xml -ErrorAction SilentlyContinue } | ForEach-Object FullName) $wanted
foreach ($f in Get-ChildItem "$modDir\l10n" -Filter *_Text.xml) {
  $l = $f.Name.Replace('_Text.xml', ''); $modText[$l] = Read-Texts $f.FullName
  $gameText[$l] = Read-Texts ($modules | ForEach-Object { "$game\$_\l10n\$($f.Name)" } | Where-Object { Test-Path -LiteralPath $_ }) $wanted
  if ($modText[$l].Count -ne $modText['en_us'].Count) { "FAIL $l has $($modText[$l].Count) texts, English has $($modText['en_us'].Count)"; exit 1 }
}
"languages: $($modText.Count), game names per language: $(($gameText.Values | ForEach-Object Count | Sort-Object -Unique) -join '/')"
$fitData = @{ Resources = $allRes; Units = $allUnits; GreatWorks = $gw } | ConvertTo-Json -Depth 5 -Compress

$mock = @'
const L = __MODTEXT__; const G = __GAMETEXT__; var LANG = '__LANG__'; const D = __DATA__; D.Units.push({UnitType:'UNIT_KATYUSHA_ROCKET_LAUNCHER',Name:'LOC_UNIT_KATYUSHA_ROCKET_LAUNCHER_NAME',Tier:3,FormationClass:'FORMATION_CLASS_LAND_COMBAT'}); const lc=String.prototype.localeCompare; String.prototype.localeCompare=function(o){ return lc.call(this,o); }; /* Gameface ignores the numeric option */
const table = (rows, key) => Object.assign([...(rows||[])], { lookup: (k) => (rows||[]).find(r => r[key] === k) });
const calls = []; const rec = (n) => (...a) => { calls.push([n, ...a]); };
var GameInfo = { Civilizations:{ lookup:()=>({CivilizationType:'CIVILIZATION_ROME'}) }, Resources: table(D.Resources,'ResourceType'), Units: table(D.Units,'UnitType'), GreatWorks: table(D.GreatWorks,'GreatWorkType'),
  PlayerInventoryItems: table([{PlayerInventoryItemType:'INVENTORY_ITEM_WMD',Name:'LOC_X'}],'PlayerInventoryItemType'),
  GreatWorkObjectTypes: table(['WRITING/CODEX','RELIC/RELIC','ARTIFACT/ARTIFACT'].map(p=>({t:'GREATWORKOBJECT_'+p.split('/')[0],Name:'LOC_GREATWORK_'+p.split('/')[1]+'_NAME'})),'t'), ProgressionTreeNodes: table([{t:7,Name:'Pottery'}],'t') };
var GameContext = { localPlayerID: 0 };
var mp = false; var Configuration = { getGame: () => ({ isAnyMultiplayer: mp, isHotseat: false }) };
var unitIds = [{owner:0,id:1}];
var player = { id:0, civilizationType:1, Units:{ getUnitIds:()=>unitIds }, Resources:{ gainOffMapResource: rec('gain') }, Treasury:{ changeGoldBalance: rec('gold') },
  DiplomacyTreasury:{ changeDiplomacyBalance: rec('infl') }, Techs:{ getResearching:()=>({type:7}) }, Culture:{ getResearching:()=>({type:-1}) },
  Happiness:{ startGoldenAge: rec('golden') }, Identity:{ addWildcardAttributePoints: rec('attr') } };
var Players = { get:()=>player, grantYield: rec('yield'), grantGreatWork: rec('gw'), grantInventoryItem: rec('inv'), grantCultureSlot: rec('slot') };
var gone=false, extra={}, createOk=true, destroyOk=true; var fight={isCombat:true,attacksRemaining:0,maxNumAttacks:1,canAttack:false}; var UnitActivityTypes={AWAKE:1}; var Units = { get:(id)=>gone&&id?.id===1?null:({id:id||{owner:0,id:1},name:'Warrior',type:'UNIT_WARRIOR',location:{x:4,y:4},Health:{damage:30},Combat:id?.id===50?{attacksRemaining:1,maxNumAttacks:1}:fight,...extra}), setActivity: rec('wake'), restoreMovement: rec('restore'), setDamage: rec('dmg'), changeExperience: rec('xp'),
  create:(...a)=>{ calls.push(['Units.create',...a]); return createOk?{Success:true,ID:{owner:0,id:50}}:{Success:false}; } };
var headCity = null;
var Cities = { get:()=>({ BuildQueue:{completeProduction:rec('prod')}, addRuralPopulation:rec('pop'), Resources:{addToAssignedResourceCap:rec('cap')}, ...town }), };
var wrecks=[true,false,true]; var wall=60; var town={ owner:0, Constructibles:{getIds:()=>[0,1,2]}, Districts:{getIds:()=>[0]} };
var Constructibles={ get:(i)=>({id:i,damaged:wrecks[i]}), setDamaged:(i,d)=>{ wrecks[i]=d; } }; var Districts={ get:()=>({location:{x:1,y:1},changeDamage:(n)=>{ wall-=n; }}) };
player.Districts={ getDistrictMaxHealth:()=>100, getDistrictHealth:()=>wall }; player.Cities={ getCities:()=>[town] };
var UI = { Player:{ getHeadSelectedUnit:()=>({owner:0,id:1}), getHeadSelectedCity:()=>headCity, selectUnit: rec('select'), deselectAllUnits: rec('deselect') }, getIconURL:(t)=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="hsl('+([...t].reduce((a,c)=>a*31+c.charCodeAt(0)>>>0,7)%360)+',32%,45%)" stroke="#e5d2ac"/></svg>') };
var requestWorks = true;
var Game = { PlayerOperations:{ sendRequest:(...a)=>{ calls.push(['op',...a]); if(a[1]==='DESTROY_ELEMENT' && destroyOk) gone=true; if(requestWorks && a[1]==='CREATE_ELEMENT') unitIds=[...unitIds,{owner:0,id:9}]; } } };
var plots = {}; var WorldBuilder = { MapPlots:{ setResource:(t,l,n)=>{ calls.push(['setRes',t,l,n]); plots[l.x+','+l.y]=t; }, setAllRevealed: rec('explore') } };
var GameplayMap = { getResourceType:(x,y)=>plots[x+','+y] };
var Visibility = { revealAllPlots: rec('reveal') }; var Database = { makeHash:(s)=>'#'+s };
var Locale = { getCurrentDisplayLocale:()=>LANG, compose:(s,...a)=>{ const own=(L[LANG]||{})[s]||(G[LANG]||{})[s]; return own!==undefined ? own.replace(/\{(\d)_\w+\}/g,(m,i)=>a[i-1]) : fallbackName(s); } }; const fallbackName=(s)=>s.replace(/^LOC_(RESOURCE|UNIT|GREATWORK)_(.*)_NAME$/,(m,a,b)=>b.split('_').map(w=>w[0]+w.slice(1).toLowerCase()).join(' ')); var YieldTypes = { YIELD_SCIENCE:1, YIELD_CULTURE:2, YIELD_HAPPINESS:3 };
var CultureSlotTypes = { POLICY_CULTURE_SLOT:1 }; var PlayerOperationTypes = { GRANT_TREE_NODE:'GTN' }; var ResourceTypes = { NO_RESOURCE:-1 };
var InputActionStatuses = { START:0, FINISH:1 }; var handlers = {}; var engine = { on:(n,f)=>handlers[n]=f };
delete Element.prototype.replaceWith; /* Gameface lacks it */ var Component = class {}; var Controls = { define(){} };
'@

$tests = @'
const T=[]; const ok=(n,c)=>T.push((c?'PASS ':'FAIL ')+n);
const $$=(s)=>[...document.querySelectorAll(s)];
const press=(t)=>{ const b=$$('[role=button]').find(x=>(x.getAttribute('aria-label')||x.textContent)===t); if(!b){ T.push('FAIL no button: '+t); return; } b.click(); };
const map=(ev,x,y)=>window.dispatchEvent(new CustomEvent(ev,{cancelable:true,detail:{plotCoords:{x,y}}}));
const last=()=>JSON.stringify(calls[calls.length-1]); const status=()=>document.querySelector('.cc-status').textContent;
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
(async()=>{ try {
  handlers.InputAction('toggle-cheat-console',0); ok('ignores key START', !$$('.cc-panel').length);
  handlers.InputAction('toggle-cheat-console',1); ok('F2 opens', $$('.cc-panel').length===1);
  ok('lists every resource', $$('.cc-entry').length===GameInfo.Resources.length);
  press('x5'); calls.length=0; $$('.cc-entry')[0].click(); ok('x5 grants five', calls.filter(c=>c[0]==='gain').length===5 && calls[0][1].startsWith('#RESOURCE_'));
  ok('unarmed click reaches game', map('tuner-user-action-a',3,4)===true);
  press('Place on map'); $$('.cc-entry')[2].click(); ok('civ backdrop', document.querySelector('.cc-scene').style.backgroundImage.includes('bg-panel-rome')); ok('placing state', $$('.cc-placing').length===1); ok('one highlighted entry', $$('.cc-entry.cc-on').length===1);
  ok('map click consumed', map('tuner-user-action-a',3,4)===false); ok('resource call', /setRes.*RESOURCE_.*"x":3,"y":4.*1\]/.test(last()));
  await wait(1100); ok('placement verified: '+status(), status().startsWith('Placed'));
  press('Clear a tile'); map('tuner-user-action-a',3,4); ok('clear tile', last().includes('"setRes",-1'));
  ok('right click consumed', map('tuner-user-action-b',1,1)===false); ok('disarmed', map('tuner-user-action-a',3,4)===true && !$$('.cc-entry.cc-on').length);
  $$('.cc-entry')[1].click(); press('Stop'); ok('Stop button disarms', !$$('.cc-placing').length && !$$('.cc-entry.cc-on').length); press('Units'); const hx=$$('.cc-hex').map(e=>[e.offsetLeft,e.offsetTop]); ok('hex rows are offset, none overlap', new Set(hx.join('|').split('|')).size===hx.length && hx[4][0]>hx[0][0] && hx[8][0]===hx[0][0] && hx[3][0]===Math.max(...hx.filter((_,i)=>i%8<4).map(h=>h[0]))); const kat=$$('.cc-hex-name').find(e=>e.textContent.startsWith('Katyusha')); const rg=document.createRange(); rg.selectNodeContents(kat); ok('long name fits', rg.getBoundingClientRect().height<=kat.offsetHeight && $$('.cc-hex-long').length<10); ok('lists every unit', $$('.cc-entry').length===GameInfo.Units.filter(u=>!u.UnitType.includes('SANDBOX')).length);
  $$('.cc-entry')[0].click(); map('tuner-user-action-a',5,6); ok('unit request', last().includes('CREATE_ELEMENT'));
  await wait(1100); ok('no double spawn', !calls.some(c=>c[0]==='Units.create'));
  requestWorks=false; map('tuner-user-action-a',5,6); await wait(1100); ok('fallback spawn', calls.some(c=>c[0]==='Units.create') && status().startsWith('Spawned'));
  const shown=()=>$$('.cc-entry').filter(e=>e.offsetHeight); const type=(t)=>{ const i=$$('.cc-search-input')[0]; i.focus(); i.value=t; i.dispatchEvent(new Event('input')); };
  const all=shown().length; const tierOf=(n)=>GameInfo.Units.filter(u=>u.Tier===n && !u.UnitType.includes('SANDBOX')).length;
  press('II'); ok('tier II only: '+shown().length, shown().length===tierOf(2) && shown().every(e=>e.querySelector('.cc-tier').textContent==='II'));
  press('Civilians'); ok('empty message', !shown().length && $$('.cc-empty')[0].offsetHeight>0); press('Show everything'); ok('tiers reset', shown().length===all && !$$('.cc-empty')[0].offsetHeight);
  type('WARR'); ok('search finds '+shown().length, shown().length>0 && shown().length<all && shown().every(e=>/warr/i.test(e.textContent)) && document.activeElement===$$('.cc-search-input')[0]);
  press('I'); ok('search plus tier', $$('.cc-search-input')[0].value==='WARR' && shown().length>0 && shown().every(e=>/warr/i.test(e.textContent) && e.querySelector('.cc-tier').textContent==='I')); press('All tiers');
  $$('.cc-search-input')[0].focus(); shown()[0].click(); ok('picking a unit ends typing', document.activeElement===document.body && $$('.cc-placing').length===1); press('Stop');
  $$('.cc-search-input')[0].focus(); map('tuner-user-action-a',1,1); ok('map click ends typing', document.activeElement===document.body);
  $$('.cc-search-input')[0].focus(); $$('.cc-search-input')[0].dispatchEvent(new KeyboardEvent('keydown',{code:'Escape',bubbles:true})); ok('Escape ends typing, panel stays', document.activeElement===document.body && $$('.cc-panel').length===1);
  press('Clear search'); ok('clear button', shown().length===all && $$('.cc-search-input')[0].value===''); type('zzz'); ok('no match message', !shown().length && $$('.cc-empty')[0].offsetHeight>0);
  press('Items'); ok('new tab clears search', $$('.cc-search-input')[0].value===''); ok('lists items', $$('.cc-entry').length===GameInfo.GreatWorks.length+1); $$('.cc-entry').find(e=>e.textContent==='Wmd').click(); const names=$$('.cc-line-name').map(e=>e.textContent); ok('numbers sort naturally', names.indexOf('Codex 2')<names.indexOf('Codex 10') && names.indexOf('Codex 10')<names.indexOf('Codex 11')); ok('item names unique', new Set(names).size===names.length); ok('inventory item', last()==='["inv",0,0,5]');
  press('Empire'); for(const b of ['+5,000 Gold','+1,000 Influence','+500 Science','Finish current tech Science','Start celebration Happiness','+1 Policy slot','Explore whole map','Remove fog of war']){ const n=calls.length; press(b); ok(b+' -> '+status(), calls.length>n && !$$('.cc-error').length); }
  press('Finish current civic Culture'); ok('error shown: '+status(), $$('.cc-error').length===1);
  press('Actions'); press('Heal'); ok('heal', last().startsWith('["dmg"')); const destroyed=()=>calls.filter(c=>c[2]==='DESTROY_ELEMENT').length;
  for(const [n,x] of [['commander',{isCommanderUnit:true}],['in army',{armyId:{owner:0,id:5}}],['embarked',{isEmbarked:true}],['busy',{isBusy:true}],['unreadable',{Health:null}]]){ extra=x; press('Reset action'); ok('refuses '+n+': '+status(), !destroyed() && $$('.cc-error').length===1); } extra={};
  fight.attacksRemaining=1; press('Reset action'); ok('unused attack only refills: '+status(), !destroyed() && status().endsWith('movement restored.')); fight.attacksRemaining=0; fight.maxNumAttacks=0; press('Reset action'); ok('civilian only refills', !destroyed()); fight.maxNumAttacks=1;
  destroyOk=false; let made=calls.filter(c=>c[0]==='Units.create').length; press('Reset action'); press('Reset action'); ok('no second reset meanwhile: '+status(), destroyed()===1); await wait(3300); ok('removal refused: '+status(), status().includes('Nothing was changed') && calls.filter(c=>c[0]==='Units.create').length===made); destroyOk=true;
  press('Reset action'); await wait(1300); const mk=calls.filter(c=>c[0]==='Units.create').pop(); ok('same type and tile', mk[2].Type==='UNIT_WARRIOR' && mk[2].Location.x===4 && mk[2].Location.y===4); ok('keeps damage, selects copy', calls.some(c=>c[0]==='dmg' && c[1].id===50 && c[2]===30) && calls.some(c=>c[0]==='select' && c[1].id===50)); ok('attack back: '+status(), status().endsWith('ready to attack again.') && !$$('.cc-error').length); gone=false;
  createOk=false; requestWorks=true; press('Reset action'); await wait(1300); ok('second way of creating: '+status(), last().includes('CREATE_ELEMENT') && status().startsWith('Spawned')); createOk=true; gone=false; ok('names the unit', $$('.cc-section-note')[0].textContent==='Selected: Warrior'); press('Finish production'); ok('no city: '+status(), $$('.cc-error').length===1);
  handlers.CitySelectionChanged({selected:true,cityID:{owner:0,id:4}}); handlers.CitySelectionChanged({selected:false,cityID:{owner:0,id:4}}); press('+1 population'); ok('remembers last city', last()==='["pop",1]' && !$$('.cc-error').length);
  headCity={owner:0,id:3}; press('+1 resource slot'); ok('slot', last()==='["cap",1]');
  press('Repair'); ok('repair: '+status(), !wrecks.includes(true) && wall===100 && status()==='buildings repaired: 2, districts healed: 1.'); press('Repair everything'); ok('nothing left: '+status(), status().includes('nothing was damaged'));
  const swaps=()=>calls.filter(c=>c[2]==='DESTROY_ELEMENT').length; const fightBy=(id)=>handlers.Combat({attacker:id}); const me={owner:0,id:1}; let sw=swaps(); fight.attacksRemaining=0; fight.maxNumAttacks=1; gone=false; extra={};
  fightBy(me); await wait(1000); ok('auto reset off by default', swaps()===sw);
  press('Reset after every attack: On'); await wait(20); ok('switch shows on', $$('[aria-label="Reset after every attack: On"]')[0].classList.contains('cc-on'));
  fightBy(me); fightBy(me); await wait(2200); ok('swaps once per fight: '+status(), swaps()===sw+1 && status().endsWith('ready to attack again.')); gone=false; sw=swaps();
  extra={isBusy:true}; fightBy(me); await wait(1500); ok('waits for the fight to end', swaps()===sw); extra={}; await wait(400); ok('then resets', swaps()===sw+1); await wait(1200); gone=false; sw=swaps();
  fight.attacksRemaining=1; fightBy(me); await wait(1200); ok('leaves an unused attack alone', swaps()===sw); fight.attacksRemaining=0; await wait(400); ok('resets once it is used', swaps()===sw+1); await wait(1200); gone=false; sw=swaps();
  for(const [n,x] of [['commander',{isCommanderUnit:true}],['army unit',{armyId:{owner:0,id:5}}],['embarked unit',{isEmbarked:true}]]){ extra=x; fightBy(me); await wait(900); ok('skips '+n+' quietly', swaps()===sw && !$$('.cc-error').length); } extra={};
  player.isTurnActive=false; fightBy(me); await wait(900); ok('not after the turn ended', swaps()===sw); player.isTurnActive=true; fightBy({owner:3,id:1}); await wait(900); ok('not for other players', swaps()===sw);
  gone=true; fightBy(me); await wait(900); ok('dead attacker is ignored', swaps()===sw); gone=false; mp=true; fightBy(me); await wait(900); ok('not in multiplayer', swaps()===sw); mp=false;
  fightBy(me); press('Reset after every attack: Off'); await wait(900); ok('switching off cancels', swaps()===sw);
  const moves=()=>calls.filter(c=>c[0]==='restore').length; let m=moves(); handlers.UnitMoveComplete({unit:{owner:0,id:1}}); await wait(80); ok('no refill while off', moves()===m);
  press('Unlimited movement: On'); await wait(20); m=moves(); handlers.UnitMoveComplete({unit:{owner:0,id:1}}); handlers.Combat({attacker:{owner:0,id:1}}); handlers.UnitMoveComplete({unit:{owner:3,id:1}}); await wait(80); ok('refills own units only', moves()===m+2);
  ok('toggle shows on', $$('[aria-label="Unlimited movement: On"]')[0].classList.contains('cc-on')); press('Unlimited movement: Off'); await wait(20); m=moves(); handlers.UnitMoveComplete({unit:{owner:0,id:1}}); await wait(80); ok('off again', moves()===m);
  const full=$$('.cc-panel')[0].offsetHeight; press('Units'); press('Minimise'); ok('minimised', $$('.cc-panel')[0].offsetHeight<full/3 && !$$('.cc-footer')[0].offsetHeight); $$('.cc-entry')[0].click(); ok('placing bar visible when minimised', $$('.cc-footer')[0].offsetHeight>0 && $$('.cc-stop')[0].offsetHeight>0); press('Stop'); press('Minimise'); ok('restored', $$('.cc-panel')[0].offsetHeight===full); press('Actions');
  mp=true; const n=calls.length; press('Heal'); ok('blocked in multiplayer', calls.length===n); mp=false;
  press('Close'); ok('closes', !$$('.cc-panel').length);
  const f7=()=>window.dispatchEvent(new KeyboardEvent('keydown',{code:'F2'}));
  await wait(500); f7(); ok('plain F2 opens', $$('.cc-panel').length===1); handlers.InputAction('toggle-cheat-console',1); ok('one press toggles once', $$('.cc-panel').length===1);
  const at=()=>{ const e=document.querySelector('.cc-panel'); return {left:e.offsetLeft,top:e.offsetTop}; }; const mouse=(t,e,x,y)=>t.dispatchEvent(new MouseEvent(e,{bubbles:true,button:0,clientX:x,clientY:y}));
  await wait(300); const a=at(); mouse(document.querySelector('.cc-title'),'mousedown',a.left+200,a.top+30); mouse(window,'mousemove',a.left+260,a.top+10); mouse(window,'mouseup',0,0);
  const b=at(); ok('drag moves panel by '+(b.left-a.left)+','+(b.top-a.top), Math.abs(b.left-a.left-60)<2 && Math.abs(b.top-a.top+20)<2 && !$$('.cc-dragging').length);
  mouse(window,'mousemove',700,500); ok('drop ends drag', at().left===b.left); press('Units'); ok('position survives redraw', at().left===b.left && at().top===b.top);
  mouse(document.querySelector('.cc-title'),'mousedown',at().left+200,at().top+30); mouse(window,'mousemove',9000,9000); mouse(window,'mouseup',0,0); ok('stays grabbable', at().left<=innerWidth-160 && at().top<=innerHeight-60);
  const c=at(); mouse(document.querySelector('[aria-label=Close]'),'mousedown',c.left+5,c.top+5); mouse(window,'mousemove',10,10); mouse(window,'mouseup',0,0); ok('buttons do not drag', at().left===c.left);
  await wait(500); f7(); await wait(500); f7(); ok('position survives reopen', at().left===c.left && at().top===c.top);
  press('Move'); ok('arrow snaps to opposite side', at().left===36 && !document.querySelector('.cc-panel').style.left);
  await wait(500); f7(); ok('plain F2 closes', !$$('.cc-panel').length);
} catch(e){ T.push('FAIL threw '+e.stack); }
document.body.innerHTML='<pre id="out"></pre>'; document.getElementById('out').textContent=T.join('\n'); })();
'@
$fit = @'
const bad=[]; const seen={n:0}; const $$=(s)=>[...document.querySelectorAll(s)];
const measure=(e)=>{ const g=document.createRange(); g.selectNodeContents([...e.childNodes].find(c=>c.nodeType===3)||e); const q=[...g.getClientRects()].filter(b=>b.width>0); return { lines:new Set(q.map(b=>Math.round(b.top/4))).size, left:Math.min(...q.map(b=>b.left)), right:Math.max(...q.map(b=>b.right)), box:g.getBoundingClientRect() }; };
const check=(where,e,limit,slack=1.03)=>{ seen.n++; const m=measure(e); const need=(m.right-m.left)*slack; if(m.lines!==1||m.left+need>limit+0.5) bad.push(LANG+' '+where+' "'+e.textContent+'" lines='+m.lines+' over by '+Math.round(m.left+need-limit)+'px'); };
const right=(e)=>e.getBoundingClientRect().right; let hexes=0, small=0;
const look=(where)=>{
  const tabs=$$('.cc-tab'); tabs.forEach(e=>check(where+' tab',e,right($$('.cc-tabs')[0])));
  $$('.cc-row').forEach(row=>{ const chips=[...row.children]; chips.forEach(c=>check(where+' filter',c.querySelector('.cc-chip-name'),right(row))); if(new Set(chips.map(c=>c.offsetTop)).size>1) bad.push(LANG+' '+where+' filters wrap: '+row.textContent); });
  $$('.cc-seg-item').forEach(e=>check(where+' choice',e,right(e))); $$('.cc-bar').forEach(b=>[...b.children].forEach((c,i,a)=>{ if(right(c)>right(b)+0.5||(a[i+1]&&right(c)>a[i+1].getBoundingClientRect().left+0.5)) bad.push(LANG+' '+where+' bar too wide: '+b.textContent); }));
  $$('.cc-btn').filter(e=>e.offsetWidth).forEach(e=>{ check(where+' button',e,right(e)-3); if(measure(e).left<e.getBoundingClientRect().left+2) bad.push(LANG+' '+where+' button too narrow: '+e.textContent); });
  $$('.cc-search').forEach(b=>check(where+' search',b.querySelector('.cc-search-hint'),right(b)-4));
  $$('.cc-ledger').forEach(l=>{ const box=l.querySelector('.cc-ledger-text'); [...box.children].forEach(e=>check(where+' row',e,right(box)-4)); if([...l.children].some(c=>right(c)>right(l)+0.5)) bad.push(LANG+' '+where+' row too wide: '+l.textContent); });
  $$('.cc-section').forEach(s=>{ check(where+' section',s.children[0],s.children[1].getBoundingClientRect().left-4); if(s.children[1].scrollWidth>s.children[1].clientWidth) bad.push(LANG+' '+where+' note cut: '+s.textContent); });
  check(where+' hint',$$('.cc-status')[0],right($$('.cc-status')[0]));
  $$('.cc-hex-name').forEach(e=>{ hexes++; if(e.parentNode.classList.contains('cc-hex-long')) small++; const lines=[...e.children], high=lines.reduce((s,c)=>s+c.offsetHeight,0); if(high>e.clientHeight+1||lines.some(c=>c.getBoundingClientRect().width>e.clientWidth+0.5)) bad.push(LANG+' '+where+' tile '+lines.map(c=>c.textContent+'='+Math.round(c.getBoundingClientRect().width)).join(' / ')+', high '+high+' in '+e.clientWidth+'x'+e.clientHeight); if(lines.length>1&&lines[lines.length-1].textContent.length===1) bad.push(LANG+' '+where+' single letter line: '+e.textContent); });
};
(async()=>{ const rows=[]; try { await document.fonts.ready; for(const f of ['TitleFont','BodyFont','TitleFont-JP','BodyFont-JP','BodyFont-KR','BodyFont-SC','BodyFont-TC']) await document.fonts.load('18px '+f,'Aя資자');
  headCity=null; { hexes=0; small=0; const n0=bad.length; handlers.InputAction('toggle-cheat-console',1);
    for(let i=0;i<5;i++){ $$('.cc-tab')[i].click(); if(i===4) UI.Player.getHeadSelectedUnit=()=>null; look('tab'+(i+1)); if(i===4){ UI.Player.getHeadSelectedUnit=()=>({owner:0,id:1}); }
      if(i===0){ $$('.cc-seg-item')[1].click(); look('tab1 map'); $$('.cc-seg-item')[0].click(); }
      const miss=document.querySelector('.cc-panel').textContent.match(/LOC_CHEAT\w+|\{\d_\w+\}/); if(miss) bad.push(LANG+' untranslated '+miss[0]); }
    handlers.InputAction('toggle-cheat-console',1); rows.push((bad.length>n0?'FAIL ':'PASS ')+LANG+' fits: '+hexes+' tiles, '+small+' with smaller text'); }
  } catch(e){ rows.push('FAIL fit threw '+e.stack); }
  document.body.innerHTML='<pre id="out"></pre>'; document.getElementById('out').textContent=rows.concat([...new Set(bad.map(b=>b.replace(/ tab\d( map)?/,"")))].map(b=>'FAIL '+b)).join('\n'); })();
'@
$shot = "handlers.InputAction('toggle-cheat-console',1); [...document.querySelectorAll('.cc-tab')].find(b=>b.textContent==='__TAB__').click(); __EXTRA__"
$css = '@font-face{font-family:TitleFont;src:url("__FONTS__/skemaprolivro-medium.otf")}@font-face{font-family:BodyFont;src:url("__FONTS__/coresansar45.otf")}' + 'html{font-size:18px;background:#5d7a63;}body{margin:0}*{box-sizing:border-box}fxs-scrollable{display:block;overflow-y:scroll;scrollbar-width:thin;scrollbar-color:#8c7e62 transparent}'
# Which file the engine uses for these families is not documented; the widths are the same.
foreach ($p in 'JP=DFHSMinchoStd-W7.ttf=DFP-UDMaruGothic-W6.ttf', 'KR=KoreanHAN-B.ttf=KoreanHAN-M.ttf', 'SC=DFYuan-GB-W5.ttf=DFYuan-GB-W5.ttf', 'TC=DFYuan-W7.ttf=DFYuan-W7.ttf') {
  $n, $title, $body = $p.Split('=')
  $css += "@font-face{font-family:'TitleFont-$n';src:url('__FONTS__/$title')}@font-face{font-family:'BodyFont-$n';src:url('__FONTS__/$body')}"
}
$css = $css.Replace('__FONTS__', $fonts)
$modJson = $modText | ConvertTo-Json -Depth 4 -Compress
$gameJson = $gameText | ConvertTo-Json -Depth 4 -Compress
function Write-Page($name, $script, $lang = 'en_us', $rows = $data, $names = '{}') {
  $m = $mock.Replace('__DATA__', $rows).Replace('__MODTEXT__', $modJson).Replace('__GAMETEXT__', $names).Replace('__LANG__', $lang)
  [IO.File]::WriteAllText("$dir\$name", "<!doctype html><html><head><meta charset='utf-8'><style>$css</style></head><body><script>$m</script><script>$modJs</script><script>$script</script></body></html>")
}
Write-Page 'test.html' $tests
foreach ($l in $modText.Keys) { Write-Page "fit-$l.html" $fit $l $fitData $gameJson }
# One picture per language, alternating between the two fullest tabs.
$pictures = @($modText.Keys | Where-Object { $_ -ne 'en_us' } | Sort-Object)
foreach ($l in $pictures) { foreach ($n in 2, 5) { Write-Page "lang-$l-$n.html" "handlers.InputAction('toggle-cheat-console',1); document.querySelectorAll('.cc-tab')[$($n - 1)].click();" $l $fitData $gameJson } }
Write-Page 'shot1.html' ($shot.Replace('__TAB__', 'Resources').Replace('__EXTRA__', ''))
Write-Page 'shot3.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "document.querySelectorAll('.cc-entry')[5].click()"))
Write-Page 'shot4.html' ($shot.Replace('__TAB__', 'Items').Replace('__EXTRA__', ''))
Write-Page 'shot5.html' ($shot.Replace('__TAB__', 'Actions').Replace('__EXTRA__', ''))
Write-Page 'shot6.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "document.querySelectorAll('.cc-entry')[3].click(); document.querySelector('.cc-minimize').click()"))
Write-Page 'shot7.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "[...document.querySelectorAll('.cc-seg-item')].find(b=>b.textContent==='III').click(); const i=document.querySelector('.cc-search-input'); i.value='a'; i.dispatchEvent(new Event('input'))"))
Write-Page 'shot2.html' ($shot.Replace('__TAB__', 'Empire').Replace('__EXTRA__', ''))

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$uri = 'file:///' + $dir.Replace('\', '/')
$common = '--headless=new --disable-gpu --no-first-run'
$jobs = @(Start-Process $edge "$common --user-data-dir=`"$dir\edge0`" --virtual-time-budget=70000 --dump-dom $uri/test.html" -PassThru -RedirectStandardOutput "$dir\dom.txt" -RedirectStandardError "$dir\err.txt")
foreach ($n in 1, 2, 3, 4, 5, 6, 7) { $jobs += Start-Process $edge "$common --user-data-dir=`"$dir\edge$n`" --window-size=1000,980 --screenshot=`"$dir\shot$n.png`" $uri/shot$n.html" -PassThru -RedirectStandardError "$dir\err$n.txt" }
$languages = @($modText.Keys | Sort-Object)
foreach ($l in $languages[0..5]) { $jobs += Start-Process $edge "$common --user-data-dir=`"$dir\edge-$l`" --allow-file-access-from-files --window-size=1000,980 --virtual-time-budget=30000 --dump-dom $uri/fit-$l.html" -PassThru -RedirectStandardOutput "$dir\fit-$l.txt" -RedirectStandardError "$dir\err-$l.txt" }
$jobs | Wait-Process -Timeout 90
$jobs = foreach ($l in $languages[6..11]) { Start-Process $edge "$common --user-data-dir=`"$dir\edge-$l`" --allow-file-access-from-files --window-size=1000,980 --virtual-time-budget=30000 --dump-dom $uri/fit-$l.html" -PassThru -RedirectStandardOutput "$dir\fit-$l.txt" -RedirectStandardError "$dir\err-$l.txt" }
$jobs | Wait-Process -Timeout 60
foreach ($n in 2, 5) {
  $jobs = foreach ($l in $pictures) { Start-Process $edge "$common --user-data-dir=`"$dir\edge-$l`" --allow-file-access-from-files --window-size=640,980 --screenshot=`"$dir\lang-$l-$n.png`" $uri/lang-$l-$n.html" -PassThru -RedirectStandardError "$dir\err-$l.txt" }
  $jobs | Wait-Process -Timeout 60
}
$fitLines = (@(foreach ($l in $languages) {
  $fitResult = ''
  foreach ($try in 1..40) {
    try { $fitResult = [IO.File]::ReadAllText("$dir\fit-$l.txt"); break } catch [IO.IOException] { Start-Sleep -Milliseconds 250 }
  }
  if ($fitResult -match '(?s)<pre id="out">(.*?)</pre>') { $Matches[1] } else { "FAIL no output from the language check for $l" }
}) -join "`n")
$fitLines
$dom = $null
# Edge can hold the file open for a moment after its main process has ended.
foreach ($try in 1..40) {
  try { $dom = [IO.File]::ReadAllText("$dir\dom.txt"); break } catch [IO.IOException] { Start-Sleep -Milliseconds 250 }
}
if ($null -eq $dom) { throw "Test output is still locked: $dir\dom.txt" }
if ($dom -match '(?s)<pre id="out">(.*?)</pre>') {
  $Matches[1]
  "Screenshots: $dir"
  if ($Matches[1] -match '(?m)^FAIL' -or $fitLines -match '(?m)^FAIL') { exit 1 }
} else { 'NO TEST OUTPUT'; $dom.Substring([Math]::Max(0, $dom.Length - 600)) }
