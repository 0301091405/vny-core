-- VNY // REMNANT diagnostic script
-- Run in your executor while in game. It prints a report, copies it to clipboard,
-- and installs a passive trace for the next test fight (run again after fighting).
-- The input self-test briefly taps block for ~60ms using each available input path.
local out = {}
local function add(s) table.insert(out, tostring(s)) end
local function section(name) add(""); add("=== " .. name .. " ===") end
local function try(fn, default)
  local ok, r = pcall(fn)
  if ok then return r end
  return default, tostring(r)
end
local function fmtvec(v)
  if typeof(v) == "Vector3" then
    return string.format("(%.1f, %.1f, %.1f)", v.X, v.Y, v.Z)
  end
  return tostring(v)
end
local Players = game:GetService("Players")
local LP = Players.LocalPlayer
local UIS = game:GetService("UserInputService")
local RS = game:GetService("ReplicatedStorage")
local Stats = game:GetService("Stats")
local HttpService = game:GetService("HttpService")
local cr = RS:FindFirstChild("CombatRemotes")
local ctrl = LP:FindFirstChild("PlayerScripts") and LP:FindFirstChild("PlayerScripts"):FindFirstChild("Controllers")

section("ENVIRONMENT")
add("time=" .. os.date("%Y-%m-%d %H:%M:%S"))
add(string.format("PlaceId=%s PlaceVersion=%s JobId=%s Player=%s", tostring(game.PlaceId), tostring(game.PlaceVersion), tostring(game.JobId), tostring(LP.Name)))
local execName = "unknown"
pcall(function()
  if type(identifyexecutor) == "function" then
    local a, b = identifyexecutor()
    execName = tostring(a) .. (b and (" / " .. tostring(b)) or "")
  end
end)
add("executor=" .. execName)
add(string.format("platform: TouchEnabled=%s KeyboardEnabled=%s MouseEnabled=%s GamepadEnabled=%s",
  tostring(UIS.TouchEnabled), tostring(UIS.KeyboardEnabled), tostring(UIS.MouseEnabled), tostring(UIS.GamepadEnabled)))
local ping = -1
pcall(function() ping = Stats.Network.ServerStatsItem["Data Ping"]:GetValue() end)
add(string.format("ping_ms=%.1f", tonumber(ping) or -1))
local vim, vimErr = try(function() return game:GetService("VirtualInputManager") end, nil)
add("VirtualInputManager=" .. tostring(vim ~= nil) .. (vimErr and (" err=" .. tostring(vimErr)) or ""))
add("writefile=" .. tostring(type(writefile) == "function") .. " readfile=" .. tostring(type(readfile) == "function") .. " setclipboard=" .. tostring(type(setclipboard) == "function"))

section("REMNANT LOAD STATUS")
local env = (type(getgenv) == "function" and getgenv()) or _G
local sessEnv = try(function() return rawget(env, "_vny_remnant_session") end, nil)
local sessG = try(function() return rawget(_G, "_vny_remnant_session") end, nil)
add("getgenv._vny_remnant_session=" .. tostring(sessEnv))
add("_G._vny_remnant_session=" .. tostring(sessG))
local guiTexts = {}
local seen = {}
local pg = LP:FindFirstChild("PlayerGui")
if pg then
  for _, d in ipairs(pg:GetDescendants()) do
    if d:IsA("TextLabel") or d:IsA("TextButton") or d:IsA("TextBox") then
      local t = d.Text
      if type(t) == "string" and (t:find("VNY") or t:find("v5%.") or t:find("Parry OFF") or t:find("Auto Parry")) then
        if not seen[t] then
          seen[t] = true
          guiTexts[#guiTexts + 1] = string.format("%s=%q visible=%s", d:GetFullName(), tostring(t):sub(1, 120), tostring(d.Visible))
        end
      end
    end
  end
end
add("remnant GUI texts found=" .. #guiTexts)
for i = 1, math.min(#guiTexts, 12) do add("  " .. guiTexts[i]) end
local verTexts = {}
local seenV = {}
if pg then
  for _, d in ipairs(pg:GetDescendants()) do
    if d:IsA("TextLabel") or d:IsA("TextButton") or d:IsA("TextBox") then
      local t = d.Text
      if type(t) == "string" and #t > 0 and #t < 200 then
        local low = t:lower()
        if low:find("remnant") or low:find("parry off") or t:match("[vV]%d+%.%d+") or t:match("VNY") then
          if not seenV[t] then
            seenV[t] = true
            verTexts[#verTexts + 1] = string.format("%s=%q visible=%s", d:GetFullName(), t:sub(1, 110), tostring(d.Visible))
          end
        end
      end
    end
  end
end
add("version/remnant texts found=" .. #verTexts)
for i = 1, math.min(#verTexts, 10) do add("  " .. verTexts[i]) end
if #verTexts == 0 and pg then
  local rh = pg:FindFirstChild("RHud")
  if rh then
    local shown = 0
    for _, d in ipairs(rh:GetDescendants()) do
      if (d:IsA("TextLabel") or d:IsA("TextButton")) and type(d.Text) == "string" and #d.Text > 0 then
        add(string.format("  RHud %s=%q", d.Name, d.Text:sub(1, 90)))
        shown = shown + 1
        if shown >= 12 then break end
      end
    end
  end
end

section("CONFIG remnant_config.json")
local cfgRaw = nil
if type(readfile) == "function" then cfgRaw = try(function() return readfile("remnant_config.json") end, nil) end
if type(cfgRaw) == "string" then
  add("config_read=yes bytes=" .. #cfgRaw)
  local cfg = try(function() return HttpService:JSONDecode(cfgRaw) end, nil)
  if type(cfg) == "table" then
    local s = cfg.settings or cfg
    add(string.format("version=%s parry_on=%s npc_parry=%s zombie_parry=%s auto_counter=%s dodge_on=%s auto_unsheathe=%s debug=%s",
      tostring(cfg.version), tostring(s.parry_on), tostring(s.npc_parry), tostring(s.zombie_parry),
      tostring(s.auto_counter), tostring(s.dodge_on), tostring(s.auto_unsheathe), tostring(s.debug)))
    add("key_parry=" .. string.format("%q", tostring(s.key_parry)) .. " face_enemy=" .. tostring(s.face_enemy) .. " ignore_fragment_weight=" .. tostring(s.ignore_fragment_weight))
  else
    add("config_parse=failed raw_preview=" .. cfgRaw:sub(1, 160))
  end
else
  add("config_read=no (readfile unavailable or file missing)")
end

section("CHARACTER / LOCATION")
local ch = LP.Character
local hrp = ch and ch:FindFirstChild("HumanoidRootPart")
local pos = hrp and hrp.Position or nil
local hum = ch and ch:FindFirstChildOfClass("Humanoid")
add("character=" .. tostring(ch and ch.Name) .. " pos=" .. fmtvec(pos) .. " health=" .. tostring(hum and hum.Health))
add("IsInTrainingZone=" .. tostring(LP:GetAttribute("IsInTrainingZone")) .. " CarriedCrates=" .. tostring(LP:GetAttribute("CarriedCrates")))
local zone = "?"
local tc = ctrl and ctrl:FindFirstChild("TeleportController")
if tc then
  zone = try(function()
    local m = require(tc)
    return tostring(m.GetCurrentZone(false)) .. " transit=" .. tostring(m.IsInTransit and m.IsInTransit())
  end, "err")
end
add("zone=" .. tostring(zone))
local map = workspace:FindFirstChild("Map")
local funcs = map and map:FindFirstChild("Functionals")
local z1 = funcs and funcs:FindFirstChild("1v1Zone")
local barrier = z1 and z1:FindFirstChild("DuellingPitSafeZoneBarrier")
local in_gallery = false
if barrier and pos then
  for _, part in ipairs(barrier:GetChildren()) do
    if part:IsA("BasePart") then
      local lp = part.CFrame:PointToObjectSpace(pos)
      local hs = part.Size * 0.5
      if math.abs(lp.X) <= hs.X and math.abs(lp.Y) <= hs.Y and math.abs(lp.Z) <= hs.Z then
        in_gallery = true
        break
      end
    end
  end
end
local pitHud = pg and pg:FindFirstChild("PitHud")
add(string.format("1v1Zone=%s barrier_boxes=%s in_pit_2nd_floor_gallery=%s PitHud.Enabled=%s",
  tostring(z1 ~= nil), tostring(barrier and #barrier:GetChildren() or 0), tostring(in_gallery),
  tostring(pitHud and pitHud.Enabled)))
add("expected_pvp_safe(approx): gallery=" .. tostring(in_gallery) .. " zone=" .. tostring(zone) .. " training=" .. tostring(LP:GetAttribute("IsInTrainingZone") == true))

section("CONTROLLERS / INPUT")
local WC, IC, MC, IDISP, wcErr, icErr = nil, nil, nil, nil, nil, nil
if ctrl then
  local wci = ctrl:FindFirstChild("WeaponController")
  if wci then WC, wcErr = try(function() return require(wci) end, nil) end
  local ici = ctrl:FindFirstChild("InputController")
  if ici then IC, icErr = try(function() return require(ici) end, nil) end
  local mci = ctrl:FindFirstChild("MovementController")
  if mci then MC = try(function() return require(mci) end, nil) end
end
local ps = LP:FindFirstChild("PlayerScripts")
local utils = ps and ps:FindFirstChild("Utils")
local idi = utils and utils:FindFirstChild("InputDispatcher")
if idi then IDISP = try(function() return require(idi) end, nil) end
add("WeaponController=" .. tostring(WC ~= nil) .. (wcErr and (" err=" .. tostring(wcErr)) or ""))
add("InputController=" .. tostring(IC ~= nil) .. (icErr and (" err=" .. tostring(icErr)) or ""))
add("MovementController=" .. tostring(MC ~= nil) .. " InputDispatcher=" .. tostring(IDISP ~= nil))
if IC then
  add("IC.SetBlockHeld=" .. type(IC.SetBlockHeld) .. " IC.IsBlockHeld=" .. type(IC.IsBlockHeld) .. " IC.HandleDefensePress=" .. type(IC.HandleDefensePress))
end
if MC then
  add("MC.UpdateFragmentCount=" .. type(MC.UpdateFragmentCount))
end
local drawn, blocking, held, canblock, weaponName = nil, nil, nil, nil, "?"
if WC then
  drawn = try(function() return WC.IsWeaponDrawn() end, nil)
  blocking = try(function() return WC.IsBlocking() end, nil)
  canblock = try(function() return WC.CanBlock() end, nil)
  weaponName = try(function()
    local w = WC.GetCurrentWeapon and WC.GetCurrentWeapon()
    return w and (tostring(w.Name) .. (w.ParryOnly and " [ParryOnly]" or "")) or "nil"
  end, "?")
end
if IC then held = try(function() return IC.IsBlockHeld() end, nil) end
add(string.format("weapon=%s drawn=%s blocking=%s held=%s canblock=%s", tostring(weaponName), tostring(drawn), tostring(blocking), tostring(held), tostring(canblock)))

section("INPUT SELF-TEST (~1s; briefly taps block)")
if not WC or not IC then
  add("self-test skipped: controllers unavailable")
elseif blocking or held then
  add("self-test skipped: block is already active/held before test (blocking=" .. tostring(blocking) .. " held=" .. tostring(held) .. ")")
elseif not drawn then
  add("self-test skipped: weapon is sheathed (IsWeaponDrawn=false) - auto parry cannot block while sheathed; draw weapon or enable auto unsheathe")
else
  local preCan = try(function() return WC.CanBlock() end, nil)
  add("pre-test canblock=" .. tostring(preCan))
  if not preCan then
    add("self-test skipped: CanBlock=false (recovery/stun/menu active)")
  else
    -- 1) native InputController path
    local okPress, pressErr = try(function() IC.SetBlockHeld(true, "Shared"); return true end, false)
    task.wait(0.07)
    local b1 = try(function() return WC.IsBlocking() end, false)
    local h1 = try(function() return IC.IsBlockHeld() end, false)
    local okRel, relErr = try(function() IC.SetBlockHeld(false); return true end, false)
    task.wait(0.35)
    local b2 = try(function() return WC.IsBlocking() end, true)
    local h2 = try(function() return IC.IsBlockHeld() end, true)
    add(string.format("native IC.SetBlockHeld test: pressOk=%s pressErr=%s afterPress(blocking=%s held=%s) releaseOk=%s releaseErr=%s afterRelease(blocking=%s held=%s)",
      tostring(okPress), tostring(pressErr), tostring(b1), tostring(h1), tostring(okRel), tostring(relErr), tostring(b2), tostring(h2)))
    -- 2) VIM right mouse path (only if not blocking now and CanBlock true)
    task.wait(0.15)
    local canNow = try(function() return WC.CanBlock() end, false)
    if vim and not b2 and not h2 and canNow then
      local vok, verr = try(function()
        vim:SendMouseButtonEvent(0, 0, 1, false, game, 0)
        vim:SendMouseButtonEvent(0, 0, 1, true, game, 0)
        return true
      end, false)
      task.wait(0.08)
      local vb = try(function() return WC.IsBlocking() end, false)
      local vh = try(function() return IC.IsBlockHeld() end, false)
      try(function() vim:SendMouseButtonEvent(0, 0, 1, false, game, 0) end, nil)
      task.wait(0.35)
      local vb2 = try(function() return WC.IsBlocking() end, true)
      local vh2 = try(function() return IC.IsBlockHeld() end, true)
      add(string.format("VIM right-click test: sendOk=%s err=%s afterPress(blocking=%s held=%s) afterRelease(blocking=%s held=%s)",
        tostring(vok), tostring(verr), tostring(vb), tostring(vh), tostring(vb2), tostring(vh2)))
    else
      add("VIM test skipped (vim=" .. tostring(vim ~= nil) .. " blocking=" .. tostring(b2) .. " held=" .. tostring(h2) .. " canNow=" .. tostring(canNow) .. ")")
    end
  end
end

section("PREVIOUS TRACE (last 60 lines)")
if type(readfile) == "function" then
  local prev = try(function() return readfile("remnant_diag_trace.txt") end, nil)
  if type(prev) == "string" and #prev > 0 then
    local linesPrev = {}
    for line in prev:gmatch("[^\r\n]+") do linesPrev[#linesPrev + 1] = line end
    add("trace_lines=" .. #linesPrev)
    local startI = math.max(1, #linesPrev - 59)
    for i = startI, #linesPrev do add("  " .. linesPrev[i]) end
  else
    add("no previous trace file found")
  end
else
  add("no readfile - skipped")
end

-- Install passive trace for the next fight (no inputs sent by the trace)
local gen = {}
getgenv()._vny_diag_gen = gen
local trace = {}
local wrap_map = nil
local MAXL = 1200
local lastPing = 0
local function getPing()
  local ok, v = pcall(function() return Stats.Network.ServerStatsItem["Data Ping"]:GetValue() end)
  if ok and type(v) == "number" then return math.floor(v + 0.5) end
  return -1
end
local function flushTrace()
  if type(writefile) == "function" then
    pcall(writefile, "remnant_diag_trace.txt", table.concat(trace, "\n"))
  end
end
local function tlog(s)
  trace[#trace + 1] = string.format("%.3f p%d %s", os.clock(), lastPing, tostring(s))
  if #trace > MAXL then table.remove(trace, 1) end
end
local function attInfo(name)
  if type(name) ~= "string" then return tostring(name) end
  local pl = Players:FindFirstChild(name)
  local c = pl and pl.Character
  if not c then
    local w = workspace:FindFirstChild(name)
    if w and w:FindFirstChild("HumanoidRootPart") then c = w end
  end
  if not c then return name .. "?" end
  local er = c:FindFirstChild("HumanoidRootPart")
  local d = -1
  if er and pos then
    local dx, dy, dz = er.Position.X - pos.X, er.Position.Y - pos.Y, er.Position.Z - pos.Z
    d = math.sqrt(dx * dx + dy * dy + dz * dz)
  end
  local ids = {}
  local h = c:FindFirstChildOfClass("Humanoid")
  local a = h and h:FindFirstChildOfClass("Animator")
  if a then
    local ok, trs = pcall(a.GetPlayingAnimationTracks, a)
    if ok and type(trs) == "table" then
      for _, tr in ipairs(trs) do
        local ok2, id = pcall(function() return tr.Animation and tr.Animation.AnimationId or "?" end)
        local ok3, tp, ln, sp = pcall(function() return tr.TimePosition, tr.Length, tr.Speed end)
        if ok2 and not tr.Looped and type(ln) == "number" and ln >= 0.2 and ln <= 5 then
          local idt = tostring(id)
          if not idt:find("Block") and not idt:find("Idle") and not idt:find("Walk") and not idt:find("Run") then
            ids[#ids + 1] = string.format("%s@%.3f/%.2f s%.2f", idt:match("%d+$") or "?", tp or -1, ln, sp or 1)
          end
        end
      end
    end
  end
  return string.format("%s d=%.1f tr=[%s]", name, d, table.concat(ids, ";"))
end
if cr then
  local function watch(rname, fmtfn)
    local r = cr:FindFirstChild(rname)
    if not r then return end
    pcall(function()
      r.OnClientEvent:Connect(function(...)
        local ok, msg = pcall(fmtfn, ...)
        if ok and msg then tlog(rname .. " " .. msg); flushTrace() end
      end)
    end)
  end
  watch("DeflectSuccess", function(a, b, c) return "att=" .. tostring(a) .. " blk=" .. tostring(c and c.block) .. " " .. attInfo(a) end)
  watch("BlockImpact", function(a, b, c) return "att=" .. tostring(a) .. " rel=" .. tostring(c and c.release) .. " " .. attInfo(a) end)
  watch("SecboxHitReceived", function(a, amt, c, d, e, kind) return string.format("att=%s amt=%s kind=%s %s", tostring(a), tostring(amt), tostring(kind), attInfo(a)) end)
  watch("GuardCaught", function(cc, seq) if cc == LP.Character then return "local seq=" .. tostring(seq) end return nil end)
  watch("DefenseRejected", function(action, seq, cc, reason, retry) if cc == LP.Character then return string.format("act=%s reason=%s retry=%s", tostring(action), tostring(reason), tostring(retry)) end return nil end)
  watch("PlayerHit", function(a, kind, b)
    local my = LP.Character
    local victim = type(b) == "table" and b.victim or nil
    if victim == my or victim == nil then return string.format("att=%s kind=%s", tostring(a), tostring(kind)) end
    return nil
  end)
end
-- Hook guard entry points: logs who called SetBlockHeld/StartBlocking/StopBlocking.
-- A remnant tap calls IC.SetBlockHeld(true,"Shared") / (false); manual block calls come
-- from InputDispatcher with src="Block" (or via VIM right-click). Caller frame included.
do
  local function tb_src()
    local ok, tb = pcall(function() return debug.traceback("", 1) end)
    if not ok or type(tb) ~= "string" then return "" end
    local n = 0
    for l in tb:gmatch("[^\r\n]+") do
      n = n + 1
      if n == 3 then return tostring(l):gsub("^%s+", ""):sub(1, 150) end
    end
    return ""
  end
  local function wrap_fn(obj, key, label)
    if type(obj) ~= "table" or type(obj[key]) ~= "function" then return end
    local reg = wrap_map[obj]
    if not reg then reg = {}; wrap_map[obj] = reg end
    if reg[key] then return end
    local orig = obj[key]
    reg[key] = orig
    obj[key] = function(...)
      local args = table.pack(...)
      local res = table.pack(orig(...))
      local h = getgenv and getgenv()._vny_diag_hook
      if h then
        local parts = {}
        for i = 1, math.min(args.n, 3) do
          local v = args[i]
          if type(v) == "boolean" or type(v) == "number" or type(v) == "string" then
            parts[#parts + 1] = tostring(v)
          elseif v == nil then
            parts[#parts + 1] = "nil"
          else
            parts[#parts + 1] = typeof(v)
          end
        end
        pcall(h, label, table.concat(parts, ","), tb_src())
      end
      return table.unpack(res, 1, res.n)
    end
  end
  if getgenv and type(getgenv) == "function" then
    local g = getgenv()
    if type(g._vny_diag_wrapmap) ~= "table" then g._vny_diag_wrapmap = setmetatable({}, { __mode = "k" }) end
    wrap_map = g._vny_diag_wrapmap
    g._vny_diag_hook = function(label, desc, src)
      tlog("HOOK " .. tostring(label) .. "(" .. tostring(desc) .. ")" .. (src ~= "" and (" @ " .. tostring(src)) or ""))
      flushTrace()
    end
    wrap_fn(IC, "SetBlockHeld", "IC.SetBlockHeld")
    wrap_fn(IC, "HandleDefensePress", "IC.HandleDefensePress")
    wrap_fn(WC, "StartBlocking", "WC.StartBlocking")
    wrap_fn(WC, "StopBlocking", "WC.StopBlocking")
  end
end
task.spawn(function()
  lastPing = getPing()
  local lb, lh, lc
  tlog("TRACE_START")
  flushTrace()
  while getgenv()._vny_diag_gen == gen do
    task.wait(0.015)
    lastPing = getPing()
    local b, h, cb = false, false, false
    if WC then
      pcall(function() b = WC.IsBlocking and WC.IsBlocking() == true or false end)
      pcall(function() cb = WC.CanBlock and WC.CanBlock() == true or false end)
    end
    if IC then pcall(function() h = IC.IsBlockHeld and IC.IsBlockHeld() == true or false end) end
    if lb == nil then lb, lh, lc = b, h, cb end
    if b ~= lb or h ~= lh or cb ~= lc then
      tlog(string.format("STATE block=%s held=%s can=%s", tostring(b), tostring(h), tostring(cb)))
      flushTrace()
      lb, lh, lc = b, h, cb
    end
  end
end)
section("TRACE INSTALLED")
add("Passive trace is running (remnant_diag_trace.txt): STATE toggles, combat remotes and HOOK lines for SetBlockHeld/StartBlocking/StopBlocking (src + caller). Fight / test for ~30s (do NOT hold right-click manually), then run this same diagnostic script again and send the new report + remnant_diag_trace.txt.")

local report = table.concat(out, "\n")
if type(setclipboard) == "function" then pcall(setclipboard, report) end
if type(writefile) == "function" then pcall(writefile, "remnant_diag_report.txt", report) end
print(report)
