# Runs the panel against a mocked engine in headless Microsoft Edge.
param([string]$GamePath = "${env:ProgramFiles(x86)}\Steam\steamapps\common\Sid Meier's Civilization VII")
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:TEMP 'cheat-console-tests'
New-Item -ItemType Directory -Force $dir | Out-Null
$game = Join-Path $GamePath 'Base\modules'
if (-not (Test-Path -LiteralPath $game)) { throw "Game not found at $GamePath. Pass -GamePath." }
$fonts = ([Uri](Join-Path $game 'core\fonts')).AbsoluteUri.Replace("'", '%27')
$modJs = [IO.File]::ReadAllText((Join-Path (Split-Path $PSScriptRoot) 'cheat-console\ui\cheat-console.js'))

# These only exist for the simulation's script or the tuner; called from a mod they can crash the game.
foreach ($call in 'updateAgeProgressionPoints', 'changeHasBuildQueue', 'VictoryManager', 'LegacyPaths') {
  if ($modJs.Contains($call)) { "FAIL uses $call, which is not meant for App UI"; exit 1 }
}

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
$terrains = Get-Rows $xml 'Terrains' 'TerrainType'; $biomes = Get-Rows $xml 'Biomes' 'BiomeType'; $features = Get-Rows $xml 'Features' 'FeatureType'; $wonders = Get-Rows $xml 'Feature_NaturalWonders' 'FeatureType'
"rows: resources=$($res.Count) units=$($units.Count) greatworks=$($gw.Count)"
$data = @{ Resources = $res; Units = $units; GreatWorks = $gw; Terrains = $terrains; Biomes = $biomes; Features = $features; Wonders = $wonders; Upgrades = (Get-Rows $xml 'UnitUpgrades' 'Unit'); Replaces = (Get-Rows $xml 'UnitReplaces' 'CivUniqueUnitType') } | ConvertTo-Json -Depth 5 -Compress

# Texts of the mod, and the game's own names, in every language.
$modText = @{}; $gameText = @{}
$allXml = Get-ChildItem "$game\base-standard\data", "$game\age-antiquity\data", "$game\age-exploration\data", "$game\age-modern\data" -Recurse -Filter *.xml | ForEach-Object FullName
$allRes = Get-Rows ($allXml | Where-Object { $_ -match 'resources' }) 'Resources' 'ResourceType'
$allUnits = Get-Rows ($allXml | Where-Object { $_ -match 'units' }) 'Units' 'UnitType'
$wanted = @{}; foreach ($o in @($allRes) + @($allUnits) + @($terrains) + @($biomes) + @($features)) { if ($o.Name) { $wanted[$o.Name] = 1 } }
foreach ($c in 'BONUS', 'CITY', 'EMPIRE', 'FACTORY', 'TREASURE') { $wanted["LOC_RESOURCECLASS_${c}_NAME"] = 1 }
foreach ($c in 'CODEX', 'RELIC', 'ARTIFACT') { $wanted["LOC_GREATWORK_${c}_NAME"] = 1 }
$allUpgrades = Get-Rows $allXml 'UnitUpgrades' 'Unit'; $allReplaces = Get-Rows $allXml 'UnitReplaces' 'CivUniqueUnitType'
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
$fitData = @{ Upgrades = $allUpgrades; Replaces = $allReplaces; Resources = $allRes; Units = $allUnits; GreatWorks = $gw; Terrains = $terrains; Biomes = $biomes; Features = $features; Wonders = $wonders } | ConvertTo-Json -Depth 5 -Compress

$mock = @'
localStorage.clear(); __SEED__ const L = __MODTEXT__; const G = __GAMETEXT__; var LANG = '__LANG__'; const D = __DATA__; D.Units.push({UnitType:'UNIT_KATYUSHA_ROCKET_LAUNCHER',Name:'LOC_UNIT_KATYUSHA_ROCKET_LAUNCHER_NAME',Tier:3,FormationClass:'FORMATION_CLASS_LAND_COMBAT'}); const lc=String.prototype.localeCompare; String.prototype.localeCompare=function(o){ return lc.call(this,o); }; /* Gameface ignores the numeric option */
const table = (rows, key) => Object.assign([...(rows||[])], { lookup: (k) => (rows||[]).find(r => r[key] === k) });
const calls = []; const rec = (n) => (...a) => { calls.push([n, ...a]); };
var GameInfo = { Civilizations:{ lookup:()=>({CivilizationType:'CIVILIZATION_ROME'}) }, Resources: table(D.Resources,'ResourceType'), Units: table(D.Units,'UnitType'), UnitUpgrades: D.Upgrades, UnitReplaces: D.Replaces, GreatWorks: table(D.GreatWorks,'GreatWorkType'),
  PlayerInventoryItems: table([{PlayerInventoryItemType:'INVENTORY_ITEM_WMD',Name:'LOC_X'}],'PlayerInventoryItemType'),
  GreatWorkObjectTypes: table(['WRITING/CODEX','RELIC/RELIC','ARTIFACT/ARTIFACT'].map(p=>({t:'GREATWORKOBJECT_'+p.split('/')[0],Name:'LOC_GREATWORK_'+p.split('/')[1]+'_NAME'})),'t'), ProgressionTreeNodes: { *[Symbol.iterator](){ yield* nodes; }, lookup:(k)=>k===7?{Name:'Pottery'}:nodes.find(n=>n.id===k) }, ProgressionTrees: { lookup:(k)=>({ProgressionTreeType:k}) }, Leaders: { lookup:()=>({LeaderType:'LEADER_XERXES'}) }, Terrains: table(D.Terrains,'TerrainType'), Biomes: table(D.Biomes,'BiomeType'), Features: table(D.Features,'FeatureType'), Feature_NaturalWonders: table(D.Wonders,'FeatureType') };
var ProgressionTreeNodeState={NODE_STATE_FULLY_UNLOCKED:5}; var grantWorks=true; var nodes=[['A','TECH',5,0],['B','TECH',1,0],['FUTURE','TECH',1,true],['OTHER','OLD',1,0],['C','CIV1',1,0],['D','CIV2',1,0]].map(([n,tree,state,rep],i)=>({ProgressionTreeNodeType:n,ProgressionTree:tree,state,Repeatable:rep,$index:i,id:'n'+i,nodeType:'n'+i}));
D.Terrains.forEach(x=>{ x.Water=x.Water==='true'; x.Impassable=x.Impassable==='true'; }); D.Features.forEach(x=>{ x.Impassable=x.Impassable==='true'; });
var rel=0, relFixed=false, war=false, allied=false, canWar=false, canAlly=false, metAnyone=true; var DiplomacyActionTypes={DIPLOMACY_ACTION_DECLARE_WAR:1,DIPLOMACY_ACTION_FORM_ALLIANCE:2};
var diplo={ hasMet:(i)=>metAnyone&&i===2, isAtWarWith:()=>war, hasAllied:()=>allied, getRelationshipLevel:()=>rel, getRelationshipLevelName:()=>'Neutral', changeRelationshipLevel:(i,n)=>{ if(!relFixed) rel+=n; }, forceDeclareWar:(i)=>{ calls.push(['force',i]); war=true; } };
var others=[{id:2,isMajor:true,leaderName:'Xerxes',Diplomacy:diplo},{id:3,isMajor:true,leaderName:'Unmet',Diplomacy:diplo},{id:4,isMajor:false,leaderName:'Minor',Diplomacy:diplo}];
for(const o of others){ o.Treasury={changeGoldBalance:rec('gold'+o.id)}; o.DiplomacyTreasury={changeDiplomacyBalance:rec('infl'+o.id)}; o.Units={getUnitIds:()=>theirs}; } var theirs=[], razed=false, towns=[], townsOk=true, upgradeOk=true;
var age=85, ageOk=true, turnsSet=0, backAs=null; var Autoplay={ isActive:false, setActive:(b)=>{ Autoplay.isActive=b; }, setTurns:(n)=>{ turnsSet=n; }, setReturnAsPlayer:(i)=>{ backAs=i; }, setObserveAsPlayer:()=>{} };
var deals=[], peaceBy='OK', pending=false; var DiplomacyDealDirection={OUTGOING:0}, DiplomacyDealItemTypes={AGREEMENTS:1}, DiplomacyDealItemAgreementTypes={MAKE_PEACE:1}, DiplomacyDealProposalActions={ACCEPTED:'OK',PROPOSED:'ASK'}; diplo.canMakePeaceWith=()=>({Success:false,FailureReasons:['Too soon.']});
var editWorks=true; var FeatureTypes={NO_FEATURE:null}; var land={'1,1':{t:'TERRAIN_FLAT'},'2,2':{t:'TERRAIN_COAST',w:1},'3,3':{t:'TERRAIN_FLAT',city:1},'4,4':{t:'TERRAIN_FLAT',f:D.Wonders[0].FeatureType},'5,5':{t:'TERRAIN_NAVIGABLE_RIVER'},'6,6':{t:'TERRAIN_FLAT',unit:1}}; var at_=(l)=>land[l.x+','+l.y]||{}; var edit=(n,k)=>(v,l)=>{ calls.push([n,v]); if(editWorks) at_(l)[k]=v; };
var MapUnits={ getUnits:(x,y)=>at_({x,y}).unit&&!razed?[{owner:2,id:77}]:[] };
var popups=[]; var fakeQueue=async()=>({DisplayQueueManager:{closeMatching:(f)=>{ popups=popups.filter(p=>!f(p)); }}}); var completed=(n,ev='TechNodeCompleted')=>{ popups.push({category:'TechCivicPopup',node:{ProgressionTreeNodeType:n}}); handlers[ev]({}); };
var GameContext = { localPlayerID: 0 };
var mp = false; var Configuration = { getGame: () => ({ isAnyMultiplayer: mp, isHotseat: false }) };
var unitIds = [{owner:0,id:1}]; var purse=100, saves=[], saveOk=true, saveStarts=true, saveAnswers=true; var SaveLocations={LOCAL_STORAGE:1}, SaveLocationCategories={NORMAL:1,QUICKSAVE:2,AUTOSAVE:4}, SaveFileTypes={GAME_STATE:3}, SerializerResult={RESULT_OK:0,RESULT_FULL:1}, GameStateStorage={getGameConfigurationSaveType:()=>7}; var Network={ saveGame:(o)=>{ saves.push(o); if(saveStarts&&saveAnswers) setTimeout(()=>handlers.SaveComplete({options:1,result:saveOk?0:1}),200); return saveStarts; } };
var player = { id:0, civilizationType:1, Units:{ getUnitIds:()=>unitIds }, Resources:{ gainOffMapResource: rec('gain') }, Treasury:{ get goldBalance(){ return purse; }, changeGoldBalance:(n,m)=>{ calls.push(['gold',n,m]); purse+=n; } },
  DiplomacyTreasury:{ changeDiplomacyBalance: rec('infl') }, Techs:{ getResearching:()=>({type:7}), getTreeType:()=>'TECH' }, Culture:{ getResearching:()=>({type:-1}), getAvailableTrees:()=>['CIV1','CIV2'] }, Diplomacy: diplo,
  Happiness:{ startGoldenAge: rec('golden') }, Identity:{ addWildcardAttributePoints: rec('attr') } };
var Players = { get:(i)=>others.find(o=>o.id===i)||player, getAlive:()=>[player,...others], grantYield: rec('yield'), grantGreatWork: rec('gw'), grantInventoryItem: rec('inv'), grantCultureSlot: rec('slot') };
var gone=false, extra={}, createOk=true, destroyOk=true; var fight={isCombat:true,attacksRemaining:0,maxNumAttacks:1,canAttack:false}; var UnitActivityTypes={AWAKE:1}; var Units = { get:(id)=>(gone&&id?.id===1)||(razed&&id?.id===77)?null:({id:id||{owner:0,id:1},name:'Warrior',type:'UNIT_WARRIOR',location:{x:4,y:4},Health:{damage:30},Combat:id?.id===50?{attacksRemaining:1,maxNumAttacks:1}:fight,...extra}), setActivity: rec('wake'), restoreMovement: rec('restore'), setDamage: rec('dmg'), changeExperience: rec('xp'),
  create:(...a)=>{ calls.push(['Units.create',...a]); return createOk?{Success:true,ID:{owner:0,id:50}}:{Success:false}; } };
var headCity = null;
var Cities = { get:()=>({ addRuralPopulation:rec('pop'), Resources:{addToAssignedResourceCap:rec('cap')}, ...town }), };
var wrecks=[true,false,true]; var wall=60; var town={ owner:0, Gold:{getTownUpgradeCost:()=>400}, BuildQueue:{isEmpty:false,completeProduction:rec('prodAll')}, addRuralPopulation:rec('pop'), Resources:{addToAssignedResourceCap:rec('cap')}, Constructibles:{getIds:()=>[0,1,2]}, Districts:{getIds:()=>[0]} };
var Constructibles={ get:(i)=>({id:i,damaged:wrecks[i]}), setDamaged:(i,d)=>{ wrecks[i]=d; } }; var Districts={ getIdAtLocation:(l)=>at_(l).city?{owner:0,id:7}:{owner:-1,id:-1}, get:()=>({location:{x:1,y:1},changeDamage:(n)=>{ wall-=n; }}) };
player.Districts={ getDistrictMaxHealth:()=>100, getDistrictHealth:()=>wall }; player.Cities={ getCities:()=>[town,...towns] };
var UI = { Player:{ getHeadSelectedUnit:()=>({owner:0,id:1}), getHeadSelectedCity:()=>headCity, selectUnit: rec('select'), deselectAllUnits: rec('deselect') }, getIconURL:(t)=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="hsl('+([...t].reduce((a,c)=>a*31+c.charCodeAt(0)>>>0,7)%360)+',32%,45%)" stroke="#e5d2ac"/></svg>') };
var requestWorks = true;
var CityCommandTypes={PURCHASE:'BUY'}, OrderTypes={ORDER_TOWN_UPGRADE:'UP'}; var rich=true, why; var Game = { CityCommands:{ canStart:(i,c,a)=>({Success:rich&&purse>=400&&c==='BUY'&&a.Directive==='UP',FailureReasons:why}), sendRequest:(...a)=>{ calls.push(['city',...a]); if(upgradeOk){ town.isTown=false; purse-=400; } } }, DiplomacyDeals:{ clearWorkingDeal:()=>deals.push(['clear']), addItemToWorkingDeal:(d,i)=>deals.push(['add',d.player2,d.player1,i.agreementType]), sendWorkingDeal:(d,a)=>{ deals.push(['send',a]); if(a===peaceBy) war=false; }, hasPendingDeal:()=>pending }, AgeProgressManager:{ getCurrentAgeProgressionPoints:()=>age, getMaxAgeProgressionPoints:()=>140, get isAgeOver(){ return age>=140; } }, ProgressionTrees:{ getTree:(p,k)=>({nodes:nodes.filter(n=>n.ProgressionTree===k)}) }, PlayerOperations:{ canStart:(p,o)=>({Success:o==='DW'?canWar:canAlly}), sendRequest:(...a)=>{ calls.push(['op',...a]); if(a[1]==='DW') war=true; if(a[1]==='FA') allied=true; if(a[1]==='GTN' && a[2].ProgressionTreeNodeType===2){ if(ageOk) age+=10; } else if(a[1]==='GTN' && a[2].FullyUnlock===1 && grantWorks) nodes[a[2].ProgressionTreeNodeType].state=5; if(a[1]==='DESTROY_ELEMENT' && destroyOk){ if(a[2].LocalID===77) razed=true; else gone=true; } if(a[1]==='CREATE_ELEMENT' && a[2].Kind==='CITY'){ if(townsOk && !towns.some(c=>c.location.x===a[2].Location.x)) towns.push({location:a[2].Location,isTown:true}); } else if(requestWorks && a[1]==='CREATE_ELEMENT'){ if(a[2].Owner===2) theirs=[...theirs,{owner:2,id:8}]; else unitIds=[...unitIds,{owner:0,id:9}]; } } } };
var plots = {}; var WorldBuilder = { MapPlots:{ setTerrain:edit('setT','t'), setBiome:edit('setB','b'), setFeature:edit('setF','f'), setResource:(t,l,n)=>{ calls.push(['setRes',t,l,n]); plots[l.x+','+l.y]=t; }, setAllRevealed: rec('explore') } };
var GameplayMap = { getIndexFromLocation:(l)=>l.x*1000+l.y, getLocationFromIndex:(i)=>({x:Math.floor(i/1000),y:i%1000}), isImpassable:(x,y)=>at_({x,y}).t==='TERRAIN_MOUNTAIN', getPlotIndicesInRadius:(x,y,r)=>{ const o=[]; for(let a=-r;a<=r;a++) for(let b=-r;b<=r;b++) o.push((x+a)*1000+y+b); return o; }, isWater:(x,y)=>!!at_({x,y}).w, getTerrainType:(x,y)=>at_({x,y}).t, getBiomeType:(x,y)=>at_({x,y}).b, getFeatureType:(x,y)=>at_({x,y}).f, getResourceType:(x,y)=>plots[x+','+y] };
var Visibility = { revealAllPlots: rec('reveal') }; var Database = { makeHash:(s)=>'#'+s };
var Locale = { getCurrentDisplayLocale:()=>LANG, compose:(s,...a)=>{ const own=(L[LANG]||{})[s]||(G[LANG]||{})[s]; return own!==undefined ? own.replace(/\{(\d)_\w+\}/g,(m,i)=>a[i-1]) : fallbackName(s); } }; const fallbackName=(s)=>s.replace(/^LOC_(RESOURCE|UNIT|GREATWORK|TERRAIN|BIOME|FEATURE)_(.*)_NAME$/,(m,a,b)=>b.split('_').map(w=>w[0]+w.slice(1).toLowerCase()).join(' ')); var YieldTypes = { YIELD_SCIENCE:1, YIELD_CULTURE:2, YIELD_HAPPINESS:3 };
var CultureSlotTypes = { POLICY_CULTURE_SLOT:1 }; var PlayerOperationTypes = { GRANT_TREE_NODE:'GTN', DECLARE_WAR:'DW', FORM_ALLIANCE:'FA' }; var ResourceTypes = { NO_RESOURCE:-1 };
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
  handlers.InputAction('toggle-cheat-console',1); ok('F2 opens', $$('.cc-panel').length===1); ok('keeps the position from version 3', $$('.cc-panel')[0].style.left==='40px');
  ok('lists every resource', $$('.cc-entry').length===GameInfo.Resources.length);
  press('x5'); calls.length=0; $$('.cc-entry')[0].click(); ok('x5 grants five', calls.filter(c=>c[0]==='gain').length===5 && calls[0][1].startsWith('#RESOURCE_'));
  ok('unarmed click reaches game', map('tuner-user-action-a',3,4)===true);
  press('Place on map'); $$('.cc-entry')[2].click(); ok('civ backdrop', document.querySelector('.cc-scene').style.backgroundImage.includes('bg-panel-rome')); ok('placing state', $$('.cc-placing').length===1); ok('one highlighted entry', $$('.cc-entry.cc-on').length===1);
  ok('map click consumed', map('tuner-user-action-a',3,4)===false); ok('resource call', /setRes.*RESOURCE_.*"x":3,"y":4.*1\]/.test(last()));
  await wait(1100); ok('placement verified: '+status(), status().startsWith('Placed'));
  press('Clear a tile'); map('tuner-user-action-a',3,4); ok('clear tile', last().includes('"setRes",-1'));
  ok('right click consumed', map('tuner-user-action-b',1,1)===false); ok('disarmed', map('tuner-user-action-a',3,4)===true && !$$('.cc-entry.cc-on').length);
  $$('.cc-entry')[1].click(); press('Stop'); ok('Stop button disarms', !$$('.cc-placing').length && !$$('.cc-entry.cc-on').length); const hx=$$('.cc-hex').map(e=>[e.offsetLeft,e.offsetTop]); ok('hex rows are offset, none overlap', new Set(hx.join('|').split('|')).size===hx.length && hx[4][0]>hx[0][0] && hx[8][0]===hx[0][0] && hx[3][0]===Math.max(...hx.filter((_,i)=>i%8<4).map(h=>h[0]))); press('Units');
  { const at=(n,tier)=>{ const e=$$('.cc-hex').find(x=>x.querySelector('.cc-hex-name').textContent===n&&(!tier||x.querySelector('.cc-tier')?.textContent===tier)); return e?[e.offsetLeft,e.offsetTop]:[NaN,NaN]; }; const inRow=(...l)=>l.every(([x,y],i)=>y===l[0][1]&&(!i||x>l[i-1][0]));
    ok('Warrior line is one row', inRow(at('Warrior','I'),at('Spearman','II'),at('Phalanx','III'))); ok('unique line is one row', inRow(at('Hoplite','I'),at('Hoplite','II'),at('Hoplite','III')));
    const rowOf=(p)=>Math.round((p[1]-at('Warrior')[1])/(5.57*18)); ok('unique lines follow their base line', rowOf(at('Hoplite'))>0 && rowOf(at('Legion'))<rowOf(at('Slinger')) && rowOf(at('Slinger'))<rowOf(at('Nu')) && rowOf(at('Nu'))<rowOf(at('Chariot')));
    ok('tier II starts in the second column', Math.abs(at('Chariot')[0]-(1+rowOf(at('Chariot'))%2/2)*6.4*18)<2); ok('ships after land, others last', rowOf(at('Galley'))>rowOf(at('Ballista')) && rowOf(at('Settler'))>rowOf(at('Quadrireme')));
    const spots=$$('.cc-hex').map(e=>e.offsetLeft+','+e.offsetTop); ok('no units overlap', new Set(spots).size===spots.length); press('II'); const top=$$('.cc-hex').slice(0,4).map(e=>e.offsetTop); ok('one tier closes up', new Set(top).size===1); press('All tiers'); }
  const kat=$$('.cc-hex-name').find(e=>e.textContent.startsWith('Katyusha')); const rg=document.createRange(); rg.selectNodeContents(kat); ok('long name fits', rg.getBoundingClientRect().height<=kat.offsetHeight && $$('.cc-hex-long').length<10); ok('lists every unit', $$('.cc-entry').length===GameInfo.Units.filter(u=>!u.UnitType.includes('SANDBOX')).length);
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
  press('Empire'); ok('saving first is on by default', $$('[aria-label="Save before big cheats: On"]')[0].classList.contains('cc-on')); press('Save before big cheats: Off'); for(const b of ['+5,000 Gold','+1,000 Influence','+500 Science','Finish current tech Science','Start celebration Happiness','Policy slots +1','Explore whole map','Remove fog of war']){ const n=calls.length; press(b); ok(b+' -> '+status(), calls.length>n && !$$('.cc-error').length); }
  press('Finish current civic Culture'); ok('error shown: '+status(), $$('.cc-error').length===1);
  press('Actions'); press('Heal'); ok('heal', last().startsWith('["dmg"')); const destroyed=()=>calls.filter(c=>c[2]==='DESTROY_ELEMENT').length;
  for(const [n,x] of [['commander',{isCommanderUnit:true}],['in army',{armyId:{owner:0,id:5}}],['embarked',{isEmbarked:true}],['busy',{isBusy:true}],['unreadable',{Health:null}]]){ extra=x; press('Reset action'); ok('refuses '+n+': '+status(), !destroyed() && $$('.cc-error').length===1); } extra={};
  fight.attacksRemaining=1; press('Reset action'); ok('unused attack only refills: '+status(), !destroyed() && status().endsWith('movement restored.')); fight.attacksRemaining=0; fight.maxNumAttacks=0; press('Reset action'); ok('civilian only refills', !destroyed()); fight.maxNumAttacks=1;
  destroyOk=false; let made=calls.filter(c=>c[0]==='Units.create').length; press('Reset action'); press('Reset action'); ok('no second reset meanwhile: '+status(), destroyed()===1); await wait(3300); ok('removal refused: '+status(), status().includes('Nothing was changed') && calls.filter(c=>c[0]==='Units.create').length===made); destroyOk=true;
  press('Reset action'); await wait(1300); const mk=calls.filter(c=>c[0]==='Units.create').pop(); ok('same type and tile', mk[2].Type==='UNIT_WARRIOR' && mk[2].Location.x===4 && mk[2].Location.y===4); ok('keeps damage, selects copy', calls.some(c=>c[0]==='dmg' && c[1].id===50 && c[2]===30) && calls.some(c=>c[0]==='select' && c[1].id===50)); ok('attack back: '+status(), status().endsWith('ready to attack again.') && !$$('.cc-error').length); gone=false;
  createOk=false; requestWorks=true; press('Reset action'); await wait(1300); ok('second way of creating: '+status(), last().includes('CREATE_ELEMENT') && status().startsWith('Spawned')); createOk=true; gone=false; ok('names the unit', $$('.cc-section-note')[0].textContent==='Selected: Warrior'); press('Finish production'); ok('no city: '+status(), $$('.cc-error').length===1);
  handlers.CitySelectionChanged({selected:true,cityID:{owner:0,id:4}}); handlers.CitySelectionChanged({selected:false,cityID:{owner:0,id:4}}); press('Population'); ok('remembers last city', last()==='["pop",1]' && !$$('.cc-error').length);
  headCity={owner:0,id:3}; press('Resource slots'); ok('slot', last()==='["cap",1]');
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
  const twice=(b)=>{ press(b); press(b); };
  press('Empire'); for(const [b,n] of [['Attribute points +5','["attr",5]'],['Policy slots +3','["slot",0,1,3]']]){ press(b); ok(b+' -> '+status(), last()===n); }
  let g=calls.length; press('All technologies'); ok('learning all asks first', calls.length===g && $$('[aria-label="All technologies"]')[0].textContent==='Click again'); await wait(3200); ok('and forgets after a while', $$('[aria-label="All technologies"]')[0].textContent==='Learn all');
  const grants=()=>calls.filter(c=>c[2]==='GTN' && c[3].FullyUnlock===1).map(c=>c[3].ProgressionTreeNodeType).join(); twice('All technologies'); ok('grants only the missing techs of this tree: '+grants(), grants()==='1'); await wait(2100); completed('B'); await wait(30); ok('learning all shows no popups', !popups.length); ok('counts them: '+status(), status()==='Learned: 1.'); twice('All technologies'); ok('nothing left: '+status(), grants()==='1' && status().startsWith('Everything'));
  grantWorks=false; twice('All civics'); await wait(2100); ok('reports when nothing was granted: '+status(), $$('.cc-error').length===1); grantWorks=true; twice('All civics'); await wait(2100); ok('civics: '+status(), status()==='Learned: 2.');
  press('Actions'); const pops=()=>calls.filter(c=>c[0]==='pop').length; let q=pops(); press('x5'); press('Population'); ok('five population: '+status(), pops()===q+5 && status().endsWith('Population +5')); q=pops(); press('Population: All of them'); ok('population everywhere: '+status(), pops()===q+5 && status().startsWith('All settlements')); press('x1'); q=pops(); press('Population'); ok('back to one', pops()===q+1);
  press('Diplomacy'); ok('lists only civilizations you met', $$('.cc-ledger-icon').length===1 && $$('.cc-ledger-name')[0].textContent==='Xerxes'); const note=()=>$$('.cc-ledger-note')[0].textContent; ok('shows the relationship: '+note(), note()==='Neutral (0)');
  press('Xerxes +20'); await wait(1100); ok('relationship up: '+status(), note()==='Neutral (20)' && status()==='Xerxes: relationship is now 20.'); relFixed=true; press('Xerxes -20'); await wait(1100); ok('says when it did not change', $$('.cc-error').length===1); relFixed=false;
  press('Form alliance: Xerxes'); ok('alliance refused: '+status(), $$('.cc-error').length===1); canAlly=true; press('Form alliance: Xerxes'); await wait(1100); ok('alliance: '+status(), note()==='Allied (20)' && !$$('.cc-error').length); allied=false;
  g=calls.length; press('Declare war: Xerxes'); ok('war asks first', calls.length===g && !war); await wait(3100); canWar=true; twice('Declare war: Xerxes'); await wait(1100); ok('war: '+status(), war && note()==='At war' && last().includes('DW')); twice('Declare war: Xerxes'); ok('already at war: '+status(), $$('.cc-error').length===1); war=false; canWar=false; twice('Declare war: Xerxes'); await wait(1100); ok('forces war if not allowed', war && last().startsWith('["force"')); war=false;
  metAnyone=false; press('Diplomacy'); ok('message when nobody is met', $$('.cc-empty')[0].textContent.startsWith('You have not met')); metAnyone=true;
  press('Map'); const lab=$$('.cc-hex').map(e=>e.textContent); ok('map types: '+lab.length, lab.length===1+GameInfo.Terrains.length-1+GameInfo.Biomes.length-1+GameInfo.Features.filter(f=>!/FLOODPLAIN/.test(f.FeatureType)&&!GameInfo.Feature_NaturalWonders.lookup(f.FeatureType)).length);
  const pick=(t2)=>$$('.cc-hex').find(e=>e.textContent===t2).click(); const edits=()=>calls.filter(c=>['setT','setB','setF'].includes(c[0])).length; const click=(x,y)=>map('tuner-user-action-a',x,y);
  pick('Hill'); ok('map pick highlights one', $$('.cc-hex.cc-on').length===1); ok('map edit click consumed', click(1,1)===false); await wait(1100); ok('terrain set: '+status(), land['1,1'].t==='TERRAIN_HILL' && status().startsWith('Placed'));
  let e0=edits(); for(const [n,x,y] of [['water',2,2],['city',3,3],['natural wonder',4,4],['river',5,5]]){ click(x,y); ok('refuses '+n+': '+status(), edits()===e0 && $$('.cc-error').length===1); }
  pick('Mountain'); click(6,6); ok('no mountain under a unit: '+status(), edits()===e0 && $$('.cc-error').length===1); land['1,1'].f='FEATURE_FOREST'; click(1,1); ok('mountain removes the forest', land['1,1'].t==='TERRAIN_MOUNTAIN' && !land['1,1'].f);
  pick('Reef 1'); e0=edits(); click(1,1); ok('no reef on land', edits()===e0); click(2,2); await wait(1100); ok('reef on water: '+status(), !!land['2,2'].f && status().startsWith('Placed')); pick('Desert'); click(1,1); await wait(1100); ok('biome: '+status(), land['1,1'].b==='BIOME_DESERT' && !$$('.cc-error').length);
  press('Remove feature'); click(2,2); ok('feature removed: '+status(), !land['2,2'].f); e0=edits(); click(4,4); ok('natural wonder stays', edits()===e0); editWorks=false; pick('Flat'); click(1,1); await wait(1100); ok('reports a failed edit: '+status(), $$('.cc-error').length===1); editWorks=true; map('tuner-user-action-b',1,1); ok('right click stops editing', click(1,1)===true);
  press('Empire'); const forName=()=>$$('.cc-for-name')[0].textContent; const rowsShown=()=>$$('.cc-ledger').length; const allRows=rowsShown(); ok('starts with you', forName()==='You' && !$$('.cc-other').length);
  press('Next civilization'); ok('steps to a met civilization: '+status(), forName()==='Xerxes' && $$('.cc-other').length===1 && status()==='Everything you give here goes to Xerxes.' && rowsShown()===5 && !$$('[aria-label="Finish current tech Science"]').length);
  press('+5,000 Gold'); ok('gold for them: '+status(), last()==='["gold2",5000,-1]' && status()==='Xerxes: +5000 Gold.'); press('+500 Science'); ok('science for them', last()==='["yield",2,1,500]');
  press('Next civilization'); ok('skips unmet ones, back to you', forName()==='You' && rowsShown()===allRows); press('Previous civilization'); ok('goes backwards too', forName()==='Xerxes'); press('Units'); ok('new tab is for you again', forName()==='You'); press('Next civilization');
  requestWorks=true; $$('.cc-entry')[0].click(); map('tuner-user-action-a',5,6); ok('unit for them: '+status(), last().includes('"Owner":2') && last().startsWith('["op",0,') && status().startsWith('Xerxes: ')); await wait(1100); ok('and it is checked there: '+status(), status().startsWith('Spawned')); press('Previous civilization'); map('tuner-user-action-a',5,6); ok('back to you while placing', last().includes('"Owner":0') && $$('.cc-entry.cc-on').length===1);
  await wait(1100); metAnyone=false; press('Empire'); ok('nobody met: arrows off', $$('.cc-alone').length===1 && forName()==='You'); metAnyone=true;
  press('Units'); press('Remove unit'); map('tuner-user-action-a',1,1); ok('no unit there: '+status(), $$('.cc-error').length===1); map('tuner-user-action-a',6,6); ok('removes a foreign unit', last().includes('"DESTROY_ELEMENT",{"Kind":"UNIT","Owner":2,"LocalID":77}')); await wait(1100); ok('removed: '+status(), status()==='Warrior removed at 6, 6.'); razed=false; destroyOk=false; map('tuner-user-action-a',6,6); await wait(1100); ok('says when it stays: '+status(), $$('.cc-error').length===1); destroyOk=true; press('Stop');
  press('Map'); land['7,7']={t:'TERRAIN_FLAT'}; land['8,8']={t:'TERRAIN_FLAT'}; land['9,9']={t:'TERRAIN_MOUNTAIN'}; const built=()=>calls.filter(c=>c[3]&&c[3].Kind==='CITY').length; pick('Town'); click(7,7); await wait(1100); ok('town: '+status(), built()===1 && status()==='Placed Town at 7, 7.' && towns[0].isTown);
  for(const [n,x,y] of [['mountain',9,9],['water',2,2],['built tile',3,3]]){ click(x,y); ok('no town on '+n+': '+status(), built()===1 && $$('.cc-error').length===1); }
  townsOk=false; pick('Town'); land['1,2']={t:'TERRAIN_FLAT'}; click(1,2); await wait(1100); ok('says when nothing was placed: '+status(), $$('.cc-error').length===1); press('Empire');
  { const ageRow=()=>$$('.cc-ledger').find(e=>e.textContent.startsWith('Age progress')); const ageNote=()=>ageRow().querySelector('.cc-ledger-note').textContent; ok('shows Age progress: '+ageNote(), ageNote()==='85 of 140, for all players');
    press('Age progress +10'); ok('Age progress grants Future Tech', last()==='["op",0,"GTN",{"ProgressionTreeNodeType":2,"FullyUnlock":1}]'); await wait(1100); ok('Age progress: '+status(), status()==='Age progress is now 95 of 140.' && ageNote().startsWith('95 '));
    popups.push({category:'Other'}); completed('B'); completed('FUTURE'); await wait(30); ok('skips only its own popup', popups.map(p=>p.node?.ProgressionTreeNodeType||p.category).join()==='Other,B'); await wait(3000); popups=[]; completed('FUTURE'); await wait(30); ok('a Future Tech you researched still shows', popups.length===1); popups=[];
    ageOk=false; press('Age progress +10'); await wait(1100); ok('says when it did not change: '+status(), $$('.cc-error').length===1 && ageNote().startsWith('95 ')); ageOk=true;
    age=135; press('Age progress +10'); await wait(1100); ok('Age over: '+status(), status().startsWith('The Age is over')); const c0=calls.length; press('Age progress +10'); ok('nothing more once it is over', calls.length===c0); age=85;
    Game.AgeProgressManager.isExtendedGame=true; press('Actions'); press('Empire'); ok('no Age row in one more turn', !ageRow()); Game.AgeProgressManager.isExtendedGame=false;
    press('Actions'); town.isTown=false; press('Upgrade to city'); ok('already a city: '+status(), $$('.cc-error').length===1); town.isTown=true; purse=50; rich=false; const buys=()=>calls.filter(c=>c[0]==='city').length; why=['Settlement limit.']; press('Upgrade to city'); await wait(400); ok('refused, gold taken back: '+status(), !buys() && purse===50 && status().includes('Settlement limit.') && $$('.cc-error').length===1); why=undefined; press('Upgrade to city'); await wait(400); ok('refused without a reason: '+status(), purse===50 && status().includes('Not possible right now.')); rich=true;
    upgradeOk=false; press('Upgrade to city'); await wait(1400); ok('stays a town, gold taken back', $$('.cc-error').length===1 && purse===50); upgradeOk=true; let b0=buys(); press('Upgrade to city'); press('Upgrade to city'); await wait(1400); ok('free city, bought once: '+status(), buys()===b0+1 && purse===50 && last().includes('"BUY",{"Directive":"UP"}') && status().endsWith('Now a city.') && !$$('.cc-error').length); press('Empire'); }
  { const count=(n)=>calls.filter(c=>c[0]===n).length; const turn=()=>handlers.LocalPlayerTurnBegin({}); press('Actions'); let h=count('dmg'), p=count('prodAll'); turn(); ok('nothing every turn by default', count('dmg')===h && count('prodAll')===p);
    press('Heal every turn: On'); ok('heals at once', count('dmg')===h+unitIds.length); turn(); ok('and every turn', count('dmg')===h+2*unitIds.length); mp=true; turn(); mp=false; ok('not in multiplayer', count('dmg')===h+2*unitIds.length); press('Heal every turn: Off'); turn(); ok('healing stops', count('dmg')===h+2*unitIds.length);
    p=count('prodAll'); town.isTown=false; press('Finish production every turn: On'); turn(); ok('finishes production', count('prodAll')===p+2); town.BuildQueue.isEmpty=true; turn(); ok('skips an empty queue', count('prodAll')===p+2); town.BuildQueue.isEmpty=false; town.isTown=true; turn(); ok('skips towns', count('prodAll')===p+2); press('Finish production every turn: Off');
    press('Empire'); purse=2500.5; press('Keep gold topped up: On'); ok('fills up gold: '+purse, purse>=10000 && purse<10001); purse=50000; let gs=count('gold'); turn(); ok('never takes gold', purse===50000 && count('gold')===gs); purse=0; turn(); ok('fills up each turn', purse===10000); press('Autoplay: 1'); purse=0; turn(); ok('not during autoplay', purse===0); Autoplay.isActive=false; handlers.AutoplayEnded(); await wait(600);
    const get=player.Treasury; player.Treasury=null; turn(); ok('reports a failure: '+status(), $$('.cc-error').length===1); player.Treasury=get; press('Keep gold topped up: Off'); }
  { press('Save before big cheats: On'); const a0=age; saves.length=0; press('Age progress +10'); ok('saves first: '+status(), age===a0 && saves.length===1 && status()==='Saving the game first...'); ok('own save, not the quicksave', saves[0].FileName==='Cheat Console' && saves[0].LocationCategories===1 && saves[0].Overwrite); press('Age progress +10'); ok('one save at a time: '+status(), saves.length===1 && $$('.cc-error').length===1);
    handlers.SaveComplete({options:4,result:0}); await wait(20); ok('ignores an autosave', age===a0); await wait(1500); ok('then the cheat runs once: '+status(), age===a0+10 && status().startsWith('Age progress is now')); handlers.SaveComplete({options:1,result:0}); await wait(20); ok('a later save does nothing', age===a0+10); saveOk=false; press('Age progress +10'); await wait(300); ok('no save, no cheat: '+status(), age===a0+10 && $$('.cc-error').length===1 && status().startsWith('Could not save')); saveOk=true;
    saveStarts=false; press('Age progress +10'); await wait(20); ok('save refused: '+status(), age===a0+10 && $$('.cc-error').length===1); saveStarts=true; saveAnswers=false; press('Age progress +10'); await wait(10200); ok('save without an answer', age===a0+10 && status().includes('Could not save')); saveAnswers=true;
    saves.length=0; press('Autoplay: 5'); ok('autoplay waits for the save', !Autoplay.isActive && $$('[aria-label="Autoplay: Off"]')[0].classList.contains('cc-on')); await wait(300); ok('then plays', Autoplay.isActive && $$('[aria-label="Autoplay: 5"]')[0].classList.contains('cc-on')); press('Autoplay: 10'); ok('more turns without a new save', turnsSet===10 && saves.length===1); press('Stop'); await wait(1100);
    press('+5,000 Gold'); ok('small cheats do not save', saves.length===1); press('Diplomacy'); war=false; canWar=true; press('Declare war: Xerxes'); press('Declare war: Xerxes'); ok('war waits for the save', !war && saves.length===2); await wait(1400); ok('then war', war); war=false; canWar=false; press('Empire'); press('Save before big cheats: Off'); ok('choice is stored', JSON.parse(localStorage.getItem('modSettings'))['cheat-console'].saveFirst===false); age=85; }
  { press('Units'); requestWorks=true; const spots=()=>calls.filter(c=>c[2]==='CREATE_ELEMENT'&&c[3].Kind==='UNIT').map(c=>c[3].Location.x+','+c[3].Location.y); press('x5'); $$('.cc-entry')[0].click(); let s0=spots().length; for(const k of ['19,19','19,20','19,21']) land[k]={t:'TERRAIN_MOUNTAIN'}; land['20,19']={w:1}; land['20,21']={city:1}; Districts.getIdAtLocation=(l)=>at_(l).city?{owner:2,id:7}:{owner:-1,id:-1}; land['21,19']={unit:1}; razed=false;
    map('tuner-user-action-a',20,20); const got=spots().slice(s0); ok('five units on free tiles: '+got.join(' '), got.length===5 && got[0]==='20,20' && new Set(got).size===5 && !got.some(k=>['19,19','19,20','19,21','20,19','20,21','21,19'].includes(k))); ok('nearest tiles first', got.includes('21,20') && got.includes('21,21')); await wait(1100); ok('reports all: '+status(), status().startsWith('Spawned 5x ') && !$$('.cc-error').length);
    for(let a=27;a<34;a++) for(let b=27;b<34;b++) land[a+','+b]={t:'TERRAIN_MOUNTAIN'}; land['30,30']={}; land['30,31']={}; s0=spots().length; map('tuner-user-action-a',30,30); ok('no more than fit', spots().length===s0+2); await wait(1100); ok('says so: '+status(), status().startsWith('Only 2 of 5 found a place') && $$('.cc-error').length===1);
    land['40,40']={w:1}; land['40,41']={w:1}; s0=spots().length; map('tuner-user-action-a',40,40); ok('ships stay on water', spots().slice(s0).sort().join(' ')==='40,40 40,41'); await wait(1100); requestWorks=false; let u0=calls.filter(c=>c[0]==='Units.create').length; map('tuner-user-action-a',50,50); await wait(1100); ok('second way for all five: '+status(), calls.filter(c=>c[0]==='Units.create').length===u0+5 && status().startsWith('Spawned 5x')); requestWorks=true; press('Stop'); press('x1'); s0=spots().length; $$('.cc-entry')[0].click(); map('tuner-user-action-a',60,60); ok('back to one', spots().length===s0+1); await wait(1100); press('Stop'); }
  { const first=()=>$$('.cc-hex').find(e=>e.offsetTop===0&&e.offsetLeft===0); const nameOf=(e)=>e.querySelector('.cc-hex-name').textContent; const star=(w,n)=>press(w+': '+n); const cs=calls.length; localStorage.setItem('modSettings',JSON.stringify({other:{a:1}})); star('Add to favourites','Archer'); ok('favourite comes first', nameOf(first())==='Archer' && nameOf($$('.cc-hex')[0])==='Archer'); ok('starring picks nothing', calls.length===cs && !$$('.cc-placing').length);
    star('Add to favourites','Slinger'); const sp=$$('.cc-hex').map(e=>e.offsetLeft+','+e.offsetTop); ok('no overlap with favourites', new Set(sp).size===sp.length); const row1=$$('.cc-hex').filter(e=>e.offsetTop===0).map(nameOf); ok('favourites have their own row: '+row1, row1.sort().join()==='Archer,Slinger'); const st=JSON.parse(localStorage.getItem('modSettings')); ok('stored, other mods untouched', st.other.a===1 && st['cheat-console'].favourites.units.join()==='UNIT_ARCHER,UNIT_SLINGER');
    press('Items'); const item=$$('.cc-line')[40].textContent; star('Add to favourites',item); ok('item first', $$('.cc-line')[0].textContent===item && !$$('.cc-empty')[0].offsetHeight); star('Remove from favourites',item); ok('and back in its place', $$('.cc-line')[40].textContent===item); press('Units'); ok('kept when switching tabs', nameOf(first())==='Archer'||nameOf(first())==='Slinger'); press('Map'); ok('no stars on the map', !$$('.cc-fav').length); press('Units'); star('Remove from favourites','Archer'); star('Remove from favourites','Slinger'); ok('Warrior is first again', nameOf($$('.cc-hex')[0])!=='Archer' && !$$('.cc-fav.cc-on').length);
    localStorage.setItem('modSettings','not json'); star('Add to favourites','Archer'); ok('never overwrites what it cannot read', localStorage.getItem('modSettings')==='not json' && nameOf(first())==='Archer'); star('Remove from favourites','Archer'); localStorage.removeItem('modSettings'); press('Empire'); }
  const onTurns=()=>$$('[aria-label^="Autoplay: "].cc-on').map(e=>e.textContent).join(); ok('autoplay is off', onTurns()==='Off'); press('Autoplay: 5'); ok('autoplay runs: '+status(), Autoplay.isActive && turnsSet===5 && backAs===0 && onTurns()==='5' && $$('.cc-stop')[0].offsetHeight>0);
  press('Actions'); ok('still shown on other tabs', status().startsWith('The computer is playing') && $$('.cc-placing').length===1); press('Unlimited movement: On'); const rs=calls.filter(c=>c[0]==='restore').length; handlers.UnitMoveComplete({unit:{owner:0,id:1}}); await wait(80); ok('no refills for the computer', calls.filter(c=>c[0]==='restore').length===rs); press('Unlimited movement: Off');
  press('Stop'); await wait(1100); ok('Stop ends it: '+status(), !Autoplay.isActive && !$$('.cc-placing').length && status()==='You are in control again.'); press('Empire'); press('Autoplay: 1'); Autoplay.isActive=false; handlers.AutoplayEnded(); await wait(600); ok('switch returns when the turns are over', onTurns()==='Off' && !$$('.cc-placing').length);
  const real=Autoplay; Autoplay=undefined; press('Autoplay: 10'); ok('refused autoplay shows off: '+status(), onTurns()==='Off' && $$('.cc-error').length===1); Autoplay=real;
  { const vis=()=>$$('.cc-ledger-pair .cc-btn').filter(e=>e.offsetWidth).map(e=>e.textContent).join('|'); metAnyone=true; war=false; press('Diplomacy'); ok('at peace: '+vis(), vis()==='Form alliance|Declare war'); war=true; handlers.DiplomacyDeclareWar({}); ok('at war: '+vis(), vis()==='Make peace');
    press('Make peace: Xerxes'); ok('peace is sent as accepted', JSON.stringify(deals)==='[["clear"],["add",2,0,1],["send","OK"]]'); await wait(1100); ok('peace: '+status(), !war && status()==='You are now at peace with Xerxes.' && vis()==='Form alliance|Declare war' && !deals.some(d=>d[1]==='ASK'));
    war=true; handlers.DiplomacyDeclareWar({}); peaceBy='ASK'; press('Make peace: Xerxes'); await wait(3200); ok('offers it if it cannot be forced: '+status(), !war && status().startsWith('You are now at peace'));
    war=true; handlers.DiplomacyDeclareWar({}); peaceBy=''; press('Make peace: Xerxes'); await wait(3200); ok('says why not: '+status(), status()==='Still at war with Xerxes. Too soon.' && $$('.cc-error').length===1 && vis()==='Make peace'); pending=true; press('Make peace: Xerxes'); await wait(3200); ok('waiting for an answer: '+status(), status()==='Peace offered to Xerxes, no answer yet.'); pending=false; war=false; }
  press('Actions'); const full=$$('.cc-panel')[0].offsetHeight; press('Units'); press('Minimise'); ok('minimised', $$('.cc-panel')[0].offsetHeight<full/3 && !$$('.cc-footer')[0].offsetHeight); $$('.cc-entry')[0].click(); ok('placing bar visible when minimised', $$('.cc-footer')[0].offsetHeight>0 && $$('.cc-stop')[0].offsetHeight>0); press('Stop'); press('Minimise'); ok('restored', $$('.cc-panel')[0].offsetHeight===full); press('Actions');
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
  const tabs=$$('.cc-tab'); { const need=tabs.reduce((s,e)=>s+measure(e).right-measure(e).left,0)*1.03+(tabs.length-1)*10, room=$$('.cc-tabs')[0].clientWidth; if(need>room||tabs.some(e=>measure(e).lines!==1)) bad.push(LANG+' tabs need '+Math.round(need)+' of '+room); }
  $$('.cc-row').forEach(row=>{ const chips=[...row.children]; chips.forEach(c=>check(where+' filter',c.querySelector('.cc-chip-name'),right(row))); if(new Set(chips.map(c=>c.offsetTop)).size>1) bad.push(LANG+' '+where+' filters wrap: '+row.textContent); });
  $$('.cc-seg-item').forEach(e=>check(where+' choice',e,right(e))); $$('.cc-bar').forEach(b=>[...b.children].forEach((c,i,a)=>{ if(right(c)>right(b)+0.5||(a[i+1]&&right(c)>a[i+1].getBoundingClientRect().left+0.5)) bad.push(LANG+' '+where+' bar too wide: '+b.textContent); }));
  $$('.cc-btn').filter(e=>e.offsetWidth).forEach(e=>{ check(where+' button',e,right(e)-3); if(/All|Learn/.test(e.getAttribute('aria-label')||'')||e.getAttribute('aria-label')===Locale.compose('LOC_CHEAT_CONSOLE_ALL_TECHS')||(e.getAttribute('aria-label')||'').startsWith(Locale.compose('LOC_CHEAT_CONSOLE_DECLARE_WAR'))){ const keep=e.textContent; if(!where.endsWith('4')&&!where.endsWith('6')) return; e.textContent=Locale.compose('LOC_CHEAT_CONSOLE_CONFIRM'); if([...e.parentNode.children].some(c=>right(c)>right(e.parentNode)+0.5)) bad.push(LANG+' confirm too wide'); e.textContent=keep; } if(measure(e).left<e.getBoundingClientRect().left+2) bad.push(LANG+' '+where+' button too narrow: '+e.textContent); });
  $$('.cc-search').forEach(b=>check(where+' search',b.querySelector('.cc-search-hint'),right(b)-4));
  $$('.cc-ledger').forEach(l=>{ const box=l.querySelector('.cc-ledger-text'); [...box.children].filter(e=>e.textContent.trim()).forEach(e=>check(where+' row',e,right(box)-4)); if([...l.children].some(c=>right(c)>right(l)+0.5)) bad.push(LANG+' '+where+' row too wide: '+l.textContent); });
  $$('.cc-section').forEach(s=>{ check(where+' section',s.children[0],s.children[1].getBoundingClientRect().left-4); if(s.children[1].scrollWidth>s.children[1].clientWidth) bad.push(LANG+' '+where+' note cut: '+s.textContent); });
  check(where+' hint',$$('.cc-status')[0],right($$('.cc-status')[0]));
  $$('.cc-hex-name').forEach(e=>{ hexes++; if(e.parentNode.classList.contains('cc-hex-long')) small++; const lines=[...e.children], high=lines.reduce((s,c)=>s+c.offsetHeight,0); if(high>e.clientHeight+1||lines.some(c=>c.getBoundingClientRect().width>e.clientWidth+0.5)) bad.push(LANG+' '+where+' tile '+lines.map(c=>c.textContent+'='+Math.round(c.getBoundingClientRect().width)).join(' / ')+', high '+high+' in '+e.clientWidth+'x'+e.clientHeight); if(lines.length>1&&lines[lines.length-1].textContent.length===1) bad.push(LANG+' '+where+' single letter line: '+e.textContent); });
};
(async()=>{ const rows=[]; try { await document.fonts.ready; for(const f of ['TitleFont','BodyFont','TitleFont-JP','BodyFont-JP','BodyFont-KR','BodyFont-SC','BodyFont-TC']) await document.fonts.load('18px '+f,'Aя資자');
  headCity=null; { hexes=0; small=0; const n0=bad.length; handlers.InputAction('toggle-cheat-console',1);
    for(let i=0;i<7;i++){ $$('.cc-tab')[i].click(); if(i===4) UI.Player.getHeadSelectedUnit=()=>null; look('tab'+(i+1)); if(i===4){ UI.Player.getHeadSelectedUnit=()=>({owner:0,id:1}); }
      if(i===1||i===3){ $$('.cc-for').forEach(f=>{ check('for',f.querySelector('.cc-for-label'),f.querySelector('.cc-for-box').getBoundingClientRect().left); check('for you',f.querySelector('.cc-for-name'),right(f.querySelector('.cc-for-name'))); }); $$('.cc-for-step')[1].click(); look('tab other'); $$('.cc-for-step')[1].click(); }
      if(i===5){ war=true; handlers.DiplomacyDeclareWar({}); look('tab war'); war=false; }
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
function Write-Page($name, $script, $lang = 'en_us', $rows = $data, $names = '{}', $seed = '') {
  $m = $mock.Replace('__DATA__', $rows).Replace('__MODTEXT__', $modJson).Replace('__GAMETEXT__', $names).Replace('__LANG__', $lang).Replace('__SEED__', $seed)
  [IO.File]::WriteAllText("$dir\$name", "<!doctype html><html><head><meta charset='utf-8'><style>$css</style></head><body><script>$m</script><script>$($modJs.Replace('import("/core/ui/context-manager/display-queue-manager.js")', 'fakeQueue()'))</script><script>$script</script></body></html>")
}
# The position as version 3 stored it.
Write-Page 'test.html' $tests -seed "localStorage.setItem('cheat-console-position', JSON.stringify({left:40,top:171}));"
foreach ($l in $modText.Keys) { Write-Page "fit-$l.html" $fit $l $fitData $gameJson }
# One picture per language, alternating between the two fullest tabs.
$pictures = @($modText.Keys | Where-Object { $_ -ne 'en_us' } | Sort-Object)
foreach ($l in $pictures) { foreach ($n in 2, 4) { Write-Page "lang-$l-$n.html" "handlers.InputAction('toggle-cheat-console',1); document.querySelectorAll('.cc-tab')[$($n - 1)].click();" $l $fitData $gameJson } }
Write-Page 'shot1.html' ($shot.Replace('__TAB__', 'Resources').Replace('__EXTRA__', ''))
Write-Page 'shot3.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "document.querySelectorAll('.cc-entry')[5].click()"))
Write-Page 'shot4.html' ($shot.Replace('__TAB__', 'Items').Replace('__EXTRA__', ''))
Write-Page 'shot5.html' ($shot.Replace('__TAB__', 'Actions').Replace('__EXTRA__', ''))
Write-Page 'shot6.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "document.querySelectorAll('.cc-entry')[3].click(); document.querySelector('.cc-minimize').click()"))
Write-Page 'shot7.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "[...document.querySelectorAll('.cc-seg-item')].find(b=>b.textContent==='III').click(); const i=document.querySelector('.cc-search-input'); i.value='a'; i.dispatchEvent(new Event('input'))"))
Write-Page 'shot2.html' ($shot.Replace('__TAB__', 'Empire').Replace('__EXTRA__', "document.querySelectorAll('.cc-for-step')[1].click()"))

# Favourites from an earlier game; the last one belongs to another Age.
Write-Page 'shot8.html' ($shot.Replace('__TAB__', 'Units').Replace('__EXTRA__', "document.querySelectorAll('.cc-entry')[6].querySelector('.cc-fav').style.opacity=0.6")) -seed "localStorage.setItem('modSettings', JSON.stringify({'cheat-console':{favourites:{units:['UNIT_ARCHER','UNIT_HORSEMAN','UNIT_SETTLER','UNIT_TANK']}}}));"
Write-Page 'shot9.html' ($shot.Replace('__TAB__', 'Empire').Replace('__EXTRA__', ''))

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$uri = 'file:///' + $dir.Replace('\', '/')
$common = '--headless=new --disable-gpu --no-first-run'
$jobs = @(Start-Process $edge "$common --user-data-dir=`"$dir\edge0`" --virtual-time-budget=240000 --dump-dom $uri/test.html" -PassThru -RedirectStandardOutput "$dir\dom.txt" -RedirectStandardError "$dir\err.txt")
foreach ($n in 1, 2, 3, 4, 5, 6, 7, 8, 9) { $jobs += Start-Process $edge "$common --user-data-dir=`"$dir\edge$n`" --window-size=1000,980 --screenshot=`"$dir\shot$n.png`" $uri/shot$n.html" -PassThru -RedirectStandardError "$dir\err$n.txt" }
$languages = @($modText.Keys | Sort-Object)
foreach ($l in $languages[0..5]) { $jobs += Start-Process $edge "$common --user-data-dir=`"$dir\edge-$l`" --allow-file-access-from-files --window-size=1000,980 --virtual-time-budget=30000 --dump-dom $uri/fit-$l.html" -PassThru -RedirectStandardOutput "$dir\fit-$l.txt" -RedirectStandardError "$dir\err-$l.txt" }
$jobs | Wait-Process -Timeout 90
$jobs = foreach ($l in $languages[6..11]) { Start-Process $edge "$common --user-data-dir=`"$dir\edge-$l`" --allow-file-access-from-files --window-size=1000,980 --virtual-time-budget=30000 --dump-dom $uri/fit-$l.html" -PassThru -RedirectStandardOutput "$dir\fit-$l.txt" -RedirectStandardError "$dir\err-$l.txt" }
$jobs | Wait-Process -Timeout 60
foreach ($n in 2, 4) {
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
