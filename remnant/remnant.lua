--[[
    VNY // REMNANT v5.80
    v5.80: high-ping close-range feint recovery - when the late-feint press delay cannot both wait for the feint cutoff and arrive in time, presses land with a wider arrival margin so a baited whiff lock ends before the attacker's fastest (C4/DF/DB) follow-up lands; adaptive runtime combat data loader (live AnimationIds/Reach/timings/hitbox profiles/lunge/feint lead), feint-late press clamp, bias hygiene, far-swing reject, counter retaliation guard, live hitbox pose lock, per-phase exact OBB scheduler + auto-unsheathe gating (guard/parry, combat engine, NPC parry, smart counter, collect/weight, ESP/lore/zone, social, config, extras, HUD)
    smart counter (weapon+exhaustion aware) | auto-collect fragments | ignore fragment weight
    party fix: live PartyUpdated remote sync | faction fix: @FactionId attribute | pistol range 18→20
    v5.11: lore ESP visibility fix | guard-dodge configurable threshold | cache GC on player leave
    whitelist flash tween fix | arena HUD plain text fix | Drawing API robust check
    v0.2 patch: PitHud rewrite | 7-layer pistol detection (start/windup/fire/hold/release/feint/fired)
    pistol parry: distance-based deflect timing | PistolShotWindup primary detection
    standoff release hook | track-safe close-range parry | deflect zone ESP
    17 attacks (12 melee + 5 pistol) | naginata v0.2 retimed | prediction gate
    2-phase naginata parry (deflect-safe lead) | combo predictor
    posture ESP | weapon matchup overlay | guard-dodge | anti-feint
    config save/load | VNY branding
]]

------------ public build: ZERO console output, config-only disk persistence ------------
local _VNY_SESSION = nil
local warn = function() end
local _real_warn = warn
local print = function() end
local writefile = writefile or function() end  -- config persistence only (no debug/disk trace)

-- singleton guard: if a previous REMNANT instance is still alive in this
-- executor environment, tear it down before this instance connects anything
do
    local env = nil
    pcall(function() if type(getgenv) == "function" then env = getgenv() end end)
    if env == nil then env = _G end
    if env ~= nil then
        local prev = nil
        pcall(function() prev = rawget(env, "_vny_remnant_unhook") end)
        if type(prev) == "function" then pcall(prev) end
        pcall(function() rawset(env, "_vny_remnant_unhook", nil) end)
        if _G ~= nil and _G ~= env then
            local prev2 = nil
            pcall(function() prev2 = rawget(_G, "_vny_remnant_unhook") end)
            if type(prev2) == "function" and prev2 ~= prev then pcall(prev2) end
            pcall(function() rawset(_G, "_vny_remnant_unhook", nil) end)
        end
        local sess = tostring(math.random(100000, 999999)) .. "-" .. tostring(math.floor((os.clock and os.clock() or 0) * 1000000))
        _VNY_SESSION = sess
        pcall(function() rawset(env, "_vny_remnant_session", sess) end)
        pcall(function() rawset(_G, "_vny_remnant_session", sess) end)
    end
end

------------ services ------------
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UIS = game:GetService("UserInputService")
local TweenService = game:GetService("TweenService")
local CS = game:GetService("CollectionService")
local LP = Players.LocalPlayer

local VIM; pcall(function() VIM = game:GetService("VirtualInputManager") end)
local _isMobile = UIS.TouchEnabled and (not UIS.KeyboardEnabled or not UIS.MouseEnabled)

-- game's native InputDispatcher — bypasses VIM, no layout switch
local _inputDispatcher = nil
pcall(function()
    local _ps = LP:WaitForChild("PlayerScripts", 5)
    local _utils = _ps and _ps:WaitForChild("Utils", 3)
    local _idisp = _utils and _utils:WaitForChild("InputDispatcher", 3)
    if _idisp then _inputDispatcher = require(_idisp) end
end)

local gui_parent; pcall(function() gui_parent = gethui() end)
if not gui_parent then pcall(function() gui_parent = game:GetService("CoreGui") end) end
if not gui_parent then gui_parent = LP:WaitForChild("PlayerGui") end

-- clear any mouse buttons left held by a previous instance (VIM right/left)
pcall(function()
    if VIM then
        VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0)
        VIM:SendMouseButtonEvent(0, 0, 1, false, game, 0)
    end
end)

------------ game validation ------------
local VALID_PLACE_IDS = { [80150624040985] = true }
if not VALID_PLACE_IDS[game.PlaceId] then
    pcall(function()
        local err_gui = Instance.new("ScreenGui")
        err_gui.Name = "VNY_Err"; err_gui.ResetOnSpawn = false
        err_gui.DisplayOrder = 9999; err_gui.Parent = gui_parent
        local bg = Instance.new("Frame")
        bg.Size = UDim2.new(1, 0, 1, 0)
        bg.BackgroundColor3 = Color3.fromRGB(8, 8, 8)
        bg.BackgroundTransparency = 0.15; bg.BorderSizePixel = 0; bg.Parent = err_gui
        local msg = Instance.new("TextLabel")
        msg.Size = UDim2.new(0.8, 0, 0, 60)
        msg.Position = UDim2.new(0.1, 0, 0.5, -30)
        msg.BackgroundTransparency = 1
        msg.Text = "this game is not supported"
        msg.TextColor3 = Color3.fromRGB(229, 72, 77)
        msg.TextSize = 28; msg.Font = Enum.Font.GothamBold
        msg.TextStrokeColor3 = Color3.new(0, 0, 0)
        msg.TextStrokeTransparency = 0.2; msg.Parent = bg
        local sub = Instance.new("TextLabel")
        sub.Size = UDim2.new(0.8, 0, 0, 24)
        sub.Position = UDim2.new(0.1, 0, 0.5, 34)
        sub.BackgroundTransparency = 1
        sub.Text = "VNY // remnant"
        sub.TextColor3 = Color3.fromRGB(100, 100, 100)
        sub.TextSize = 14; sub.Font = Enum.Font.Gotham
        sub.TextStrokeColor3 = Color3.new(0, 0, 0)
        sub.TextStrokeTransparency = 0.3; sub.Parent = bg
        task.wait(2.5)
        LP:Kick("this game is not supported")
    end)
    return
end

------------ logo loader (embedded PNG, decoded at runtime) ------------
local VNY_LOGO_B64 = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAnCAYAAABJ0cukAAAKOUlEQVR42s1Ze6wcZRX/vtm9e1/b0kttsC9vL8X21mCg1Fd8VIKAgiKPhIREQLRENJiQgFQRYZHEqBHUBDUktAaDKK4vsBoMGG6hEECKUN22d2e+98zs7Ovund2d2b179+4c//CbZr1YbOGW8v21OzN7vvP7nfM753yzmBDyiVQqta3VaiHDMAwAWDAMA6IowoZhRIZh4G63W56cnHwIADDGGNAJWgCA9cdBzvkdURQtA4AeQggjhAAhhDHGiSiKYHR01AjD8LEkxnh4cHDw+4lEAmGMUTqdRhhjBPAfP+fn51Gv10OEkABj/EcASGCMeycIg4Ex7k1PT9+5evXq23q9HkqlUkdu9no9FAQBSiQSqNvtIsMwfo0RQsiyrF3Lly/f4ft+K5FIPAkAkXYUI4TWpdPprUEQ8JGRkTPXrFkzhxCCpY4EABgYY+CcTyKEDmCMB7rd7hMY4zJCKBVFEWCMVxqGsT2dTqfq9Xpm06ZNdyMAwKZpruOc++VyeYEQclW/YSnlGCHE8X0fCCHfQgihqamp5KKQLwWABEII5fP5Pb7vg2VZBxbbz+fz987OzoJlWeTVV18dzWaziSPOmKa5s16vAyGkTCk9DQCSpmkOIoQQIeQL1WoVGGN1zvkGAMAAYMSGp6amkm8GTOy8ZVmXuq4LSqkeIeQ8hBBSSg1ns9kEIeQjUsrI8zwghFx+hMjYGc75kGVZh5rNJkxPT98XP5DNZhMAYJim+VwQBJDP538T35NSnr7YkX5gxypcADCUUsOmaebr9Trk8/mH/9f+jUYD8vn84wghlM1mE69hgFJ6ied5oJTqCCHO0fcGEEKIc/4hpdSC67oRIeRiHbXP2bb9ohDiGs75iv581mDwsbJvmuadtVoNKKWzjuOs18AGdGSur1QqwBhrCyHeE+/xX4ZiRKZp/iUIAjBN82kAwNlsNtGXZg80m02wLOuQ53mjGvTzYRgCY0wKIe5hjJ3Vb/f10ksDxY7jbOKcBzMzM0AIuRUhhPbv3z+QyWQMx3FWEkIKvu+DaZr39IN+jTHN9KQQolWpVIAQcl1sDAAwpfQ0SmlZG8toYZ2llGpLKaFSqQDnvCul/LOU8spcLpc+VuHW63WwLOsQ53xIA4tJ+4nWps05XxGDPlJ34w8Y4wgAEhMTE9Pdbve+VCqFMMbfcRxn5Z49e3ovv/xycuPGjaVer3dXr9dDAwMDX+OcT27evPnA3Nzc7pGREVSr1ToY4+SqVas+PTQ0lB0dHX1FKfXdSqWybPHGcT9hjH02nU5/JggCZBjGzomJibmDBw8mMcYLUsptg4ODX+p0OghjfNvExISvmxm8rqAopacQQlSj0QDTNBcLOmGa5kta0H9CCKFCobCKMVYol8sRIeRpQshuKWVQq9Wg1WqBZVm7+xlfVDim9T6Pxs/ofbBlWc8EQQCWZT3xGuEeg6iurlQqoJTqcM639guaMbbddd2F/pJmWdb1tVoNpJRFIcRqpdQZUsp7pJQLtm33LMv6cGw/1hSl9Bu1Wg0454Ft2+8GAJzL5VK6dF9XrVZBKdUmhJx5zAD6QRBCngqCAAghTy3e3LKsBzU7ZqlUSk9NTSUty3p+bm7uCJvayT+EYQiWZb2gK1NCkzAuhPB93wdK6V19WjMOHTq0kjHmNhoNsCzre0cV7tFWjJRzfrZt23O6hF0TRwEAcD6fX8s5r2rxfVt37Y+5rtstFAoR5/xTWvibhBDN2dlZIIR8WdtIEkJ+22g0gFJqep432i9cQsh9zWYTGGOqVqudslg/xxUFSumPtTFHKXVqJpMx+lLpptnZWZBSNhljm3Xq/ULn/QHO+ZCO1u2NRgOEEJVqtbqcc77V8zwol8uREGKH/t2gJuF9tm3P685/7XGzHy/tqKGUOpUx5uj6/6OYQS20AUrpP8IwBELIYwgh5DjOes75TL1eB0rpzfE4QCk9qIHt0uCf0en5CEII5XK5VCaTMSil+4IgAErpvrgPvekBizH2+ZmZGbBt+4ig4igIIc5zXTcqFovAGLtUp8Ct9XodhBAzjuOs1+l4sed5UaFQiIQQ53DOJ13X7enecZm2taNarYJt212l1PuPS7ivB0Ln8t5WqwWEkMf7rsdD2K/CMARK6XQul0tzzocYYwfa7TZYlvVgbMuyrN+1222glL4Sp6f+npNSns4YU0EQAGPsZ284dY4maCnlNtd15zVjV/QLmlL6LiGEX6/XgTF2h47aJzXjC4yx7drGRqVUvdFoAOf8KwCQklJWXdcFzrlwXReEEGXXdd+RyWSMTCZjLOmsTgj5aavVAsYYKZVK6f7KwRjbWa/XQUpZV0qdoZ/PaoZfius7Y+zrjUYDlFKzlUplGef8i7pCRbVaDRhjNywZ+/2CzmQyhmmaq6SUXhAEwDm/Kxa0HncHGWOH2u02MMayfYw39Cxzk9bCEGPsX+12Gwghu/W1A81ms8cYe6m/Ey/pYTVuYEKIHb7vg1KqIYSY6B97bdu+qFgsdorFYo9zfrnO89ubzSZIKWcYY+Pa4YtKpRIUi0WglL6XMfZBnfsfX3L2+4Y9lM1mE9lsNsE5f6HT6QCl9JG+KGDHcdYLIRq6b2QymYyhlBrmnP9TR+aXsT3GWFZf24cxRtPT01eiE71iZqSUHy0WiwvFYjGSUp4fh5sx9nAYhsA5p4cPH14WX5dSXlAqlSLP8yLG2IUa7Nm2bXd93z9SFOIoH9drjOOMQg8AEuPj48+2Wq2HxsbGcBRFP8QYg1Jq+8jIyFXtdhsZhvHNLVu2NBFCSQAwxsfHnwzD8PdjY2PYMIx7McawsLBwyYoVK4xGo2EnEokXp6amknv37o3eiigYAICllGuUUjVdEm8RQjzV6XSAMfa3mHml1KNSygtiQdu23axUKiCl3M05r+qT3LUnLO//n6A55zfr0gm2bYPned1CobBNi/fq+fl5kFK+opQa1il2p+/74DgO6JL53JseF97oK0AAMHK5XEoIkfM8b0HP9fdr509TSpUcx+npHL8bIYQ8zxuVUuYrlUrH87y5vnOGgd7q1Sfo83VjKnPO36kjs6vZbMYHlYVSqTTnOM5W/fwlAACU0h+85alzNBBCiL8KIXbqvN9eLBYXarUaKKUu45zfDwDAOX82fp5zfrvjOCt1JPHJBIABAB8+fHhZLpdL7d+/f0AI8fdOpwOc8yc1uNWO43hhGIIQ4kb0dlx99f6GZrMJjuOEnPMtcW4rpW4Mw7AnpZzVzCeWKu+XSjwGQggbhpFvtVrd4eHhZDKZ3KJf1SSjKLo4mUwaGON9a9eubei329HbLQqxHu7tdrtg27YLAIZt29e0Wi0oFAp1IcTESas6x1paS6VSWkpphWEISqmHhBBEa+KWk151jqO0XlipVMDzPNCH/v164Euc1KpznGP3z33fh2Kx2PU87wMniv0lN7hhwwZ07rnn4m3btj1jGMZX5+bmdq9bt+6BE/zf2tIPfPpIeUW5XF59IhvWvwHvtsYDVCoQJwAAAABJRU5ErkJggg=="

local VNY_LOGO_ASSET = nil
pcall(function()
    local decode
    pcall(function() decode = crypt.base64decode end)
    if not decode then pcall(function() decode = crypt.base64_decode end) end
    if not decode then pcall(function() decode = base64_decode end) end
    if not decode then pcall(function() decode = base64.decode end) end
    if not decode then return end

    local raw = decode(VNY_LOGO_B64)
    if not raw or #raw < 100 then return end

    local logo_path = "vny_icon.png"
    local get_asset = getcustomasset or getsynasset
    if get_asset and type(writefile) == "function" then
        writefile(logo_path, raw)
        VNY_LOGO_ASSET = get_asset(logo_path)
        print("[vny] logo asset: " .. tostring(VNY_LOGO_ASSET))
    end
end)

------------ constants (from CombatConfig RE) ------------
local DEFLECT_WINDOW = 0.18
local PARRY_CD       = 0.05  -- minimal spacing between guard presses
local DODGE_LEAD     = 0.20
local DODGE_CD       = 0.40
local DETECT_FRESH   = 0.18  -- wider window to catch animation starts reliably

-- parry lead: block pressed this many seconds BEFORE hit arrives
-- lower = block closer to hit = MORE post-hit deflect margin
-- plead 0.09 → block 90ms early → 90ms of deflect AFTER hit (centered in window)
local PARRY_LEAD     = 0.045 -- 45ms pre-hit, 135ms deflect window left after hitStart
local PARRY_LEAD_MAX = 0.60  -- hard cap (RTT-adaptive lead: arrival ~PARRY_LEAD before predicted contact)

-- v6 guard engine (PlaceVersion 7301 block mechanics)
local GUARD_TAIL       = 0.06   -- keep guard held this long after the contact window closes
local REBLOCK_GAP      = 0.03   -- release->press gap for a BlockImpact / refresh tap (RetainGuard)
local REBLOCK_DELAY    = 0.045  -- delay after BlockImpact before the reblock tap
local DEFLECT_ENDLAG_FALLBACK = 0.111
local FACE_SNAP_WINDOW = 0.60   -- snap face (no lerp) when an attack lands within this time
local GUARD_HOSTILE_R  = 7      -- hold guard while a hostile is this close
-- GHOST_FADE removed (game no longer has ghosts)

------------ config defaults ------------
-- VNY REMNANT config module (rewritten from scratch, schema v3)
-- Only intended disk write: remnant_config.json (validated JSON, atomic-ish save)
local DEFAULT_CFG = {
    parry_on = true,
    auto_reblock = true,
    dodge_on = false,
    auto_unsheathe = true,
    face_enemy = true,
    instant_face = false,
    skip_party = true,
    skip_clan = true,
    threat_strict = false,
    parry_visual = false,
    anti_feint = true,
    combo_predict = true,
    esp_exhaustion = true,
    guard_dodge = false,
    guard_dodge_pct = 85,
    matchup_overlay = true,
    parry_zone = true,
    esp_on = true,
    esp_players = true,
    esp_npcs = true,
    esp_frags = false,
    esp_lore = false,
    esp_weapon = true,
    esp_hp = true,
    esp_dist = true,
    esp_range = 200,
    col_player = {229, 72, 77},
    col_npc = {200, 150, 50},
    col_frag = {255, 255, 255},
    col_lore = {255, 50, 50},
    col_ally = {76, 195, 138},
    hl_fill = 0.82,
    hl_outline = 0.15,
    scan_range = 30,
    debug = false,
    key_menu = "RightShift",
    key_unhook = "Delete",
    key_parry = "",
    key_dodge = "",
    key_esp = "",
    key_whitelist = "MouseButton3",
    hud_visible = true,
    hud_scale = 11,
    arena_hud_visible = true,
    arena_hud_scale = 12,
    auto_collect = true,
    ignore_fragment_weight = true,
    skin_changer = false,
    no_fall_stun = false,
    fast_draw = false,
    auto_counter = true,
    smart_counter = true,
    counter_exh = 65,
    counter_backoff = 4,
    fast_strike = false,
    npc_parry = true,
    zombie_parry = true,
    npc_parry_dbg = false,
    whitelist = {},
}

------------ config save/load v2 (validated, auto-load + auto-save) ------------
local C
local save_config
local load_config
local autosave_config_tick
do
    local CFG_PATH = "remnant_config.json"
    local CONFIG_VERSION = 3
    local HttpService = game:GetService("HttpService")

    local function deep_copy(v)
        if type(v) ~= "table" then return v end
        local out = {}
        for k, val in pairs(v) do out[k] = deep_copy(val) end
        return out
    end

    local function clamp_number(key, v)
        if key == "hud_scale" or key == "arena_hud_scale" then return math.clamp(v, 8, 18) end
        if key == "scan_range" then return math.clamp(v, 5, 200) end
        if key == "esp_range" then return math.clamp(v, 50, 1000) end
        if key == "hl_fill" or key == "hl_outline" then return math.clamp(v, 0, 1) end
        if key == "guard_dodge_pct" then return math.clamp(v, 50, 100) end
        if key == "counter_exh" then return math.clamp(v, 0, 100) end
        if key == "counter_backoff" then return math.clamp(v, 0, 60) end
        return v
    end

    local function to_color3(v, def)
        local tv = type(v)
        if typeof and typeof(v) == "Color3" then
            return Color3.fromRGB(
                math.floor(math.clamp(v.R, 0, 1) * 255 + 0.5),
                math.floor(math.clamp(v.G, 0, 1) * 255 + 0.5),
                math.floor(math.clamp(v.B, 0, 1) * 255 + 0.5))
        end
        if tv == "table" and #v == 3 then
            local r, g, b = tonumber(v[1]), tonumber(v[2]), tonumber(v[3])
            if r and g and b and r == r and g == g and b == b then
                return Color3.fromRGB(
                    math.clamp(math.floor(r + 0.5), 0, 255),
                    math.clamp(math.floor(g + 0.5), 0, 255),
                    math.clamp(math.floor(b + 0.5), 0, 255))
            end
        end
        return Color3.fromRGB(def[1], def[2], def[3])
    end

    local function sanitize_value(key, def, v)
        if key == "whitelist" then
            local list = {}
            if type(v) == "table" then
                for _, name in ipairs(v) do
                    if type(name) == "string" and #name > 0 and #name <= 40 then
                        list[#list + 1] = name
                        if #list >= 100 then break end
                    end
                end
            end
            return list
        end
        if key:sub(1, 4) == "col_" then return to_color3(v, def) end
        if type(def) == "boolean" then
            if type(v) == "boolean" then return v end
            return def
        end
        if type(def) == "number" then
            if type(v) ~= "number" or v ~= v or v == math.huge or v == -math.huge then return def end
            return clamp_number(key, v)
        end
        if type(def) == "string" then
            if type(v) == "string" and #v <= 64 then return v end
            return def
        end
        return deep_copy(def)
    end

    local function serialize_settings(cfg)
        local out = {}
        for k, v in pairs(cfg) do
            if type(k) == "string" and k:sub(1, 4) == "col_" and typeof and typeof(v) == "Color3" then
                out[k] = { math.floor(v.R * 255 + 0.5), math.floor(v.G * 255 + 0.5), math.floor(v.B * 255 + 0.5) }
            elseif type(v) ~= "function" then
                out[k] = deep_copy(v)
            end
        end
        return out
    end

    function save_config(cfg)
        local ok, err = pcall(function()
            if type(writefile) ~= "function" then return end
            local payload = HttpService:JSONEncode({ version = CONFIG_VERSION, settings = serialize_settings(cfg) })
            writefile(CFG_PATH, payload)
        end)
        return ok, err
    end

    function load_config()
        local ok, raw = pcall(function()
            if type(readfile) == "function" and type(isfile) == "function" and isfile(CFG_PATH) then
                return readfile(CFG_PATH)
            end
        end)
        if not ok or type(raw) ~= "string" or raw == "" then return nil end
        local okd, data = pcall(function() return HttpService:JSONDecode(raw) end)
        if not okd or type(data) ~= "table" or data.version ~= CONFIG_VERSION or type(data.settings) ~= "table" then
            return nil
        end
        local out = {}
        for k, def in pairs(DEFAULT_CFG) do
            out[k] = sanitize_value(k, def, data.settings[k])
        end
        return out
    end

    C = {}
    for k, v in pairs(DEFAULT_CFG) do
        if type(k) == "string" and k:sub(1, 4) == "col_" then
            C[k] = Color3.fromRGB(v[1], v[2], v[3])
        else
            C[k] = deep_copy(v)
        end
    end
    local saved = load_config()
    if saved then
        for k, v in pairs(saved) do
            if DEFAULT_CFG[k] ~= nil then C[k] = v end
        end
    else
        save_config(C)
    end

    local function snapshot(cfg)
        local ok, js = pcall(function() return HttpService:JSONEncode(serialize_settings(cfg)) end)
        if ok and type(js) == "string" then return js end
        return nil
    end
    local last_snapshot = snapshot(C)

    function autosave_config_tick()
        local cur = snapshot(C)
        if not cur then return end
        if last_snapshot == nil then last_snapshot = cur; return end
        if cur == last_snapshot then return end
        last_snapshot = cur
        save_config(C)
    end
end
local COLOR_PRESETS = {
    { "red",    Color3.fromRGB(229, 72, 77) },
    { "green",  Color3.fromRGB(76, 195, 138) },
    { "blue",   Color3.fromRGB(80, 140, 230) },
    { "yellow", Color3.fromRGB(220, 185, 50) },
    { "purple", Color3.fromRGB(160, 100, 220) },
    { "cyan",   Color3.fromRGB(80, 200, 220) },
    { "white",  Color3.fromRGB(255, 255, 255) },
    { "orange", Color3.fromRGB(230, 150, 50) },
    { "pink",   Color3.fromRGB(230, 100, 170) },
}

------------ theme (achromatic dark) ------------
local T = {
    window = Color3.fromRGB(18, 18, 18),
    top    = Color3.fromRGB(14, 14, 14),
    low    = Color3.fromRGB(18, 18, 18),
    rim    = Color3.fromRGB(42, 42, 42),
    accent = Color3.fromRGB(222, 222, 222),
    edge   = Color3.fromRGB(42, 42, 42),
    well   = Color3.fromRGB(14, 14, 14),
    text   = Color3.fromRGB(214, 214, 214),
    muted  = Color3.fromRGB(138, 138, 138),
    sec    = Color3.fromRGB(138, 138, 138),
    pos    = Color3.fromRGB(76, 195, 138),
    neg    = Color3.fromRGB(229, 72, 77),
    warn   = Color3.fromRGB(220, 185, 50),
    gold   = Color3.fromRGB(200, 162, 102),
}

------------ attack database (v4.0: from AnimationTimingCache EXACT data) ------------
-- hit times are EXACT hitStart values from the game's own timing system
-- 2-phase attacks have hit2 = second hit window (naginata C2, C4, DashFwd)
local ATTACKS = {}
local FEINTS = {}

local function reg(id, w, n, hit, hit2, hend, ranged)
    ATTACKS["rbxassetid://" .. id] = { weapon = w, name = n, hit = hit, hit2 = hit2, hend = hend, ranged = ranged }
end

-- katana (6 attacks, all single-phase, EXACT hitStart from AnimationTimingCache)
reg("97838375577779",  "Katana", "C1", 0.550)  -- hitEnd=0.733 dur=1.083
reg("112849345610605", "Katana", "C2", 0.583)  -- hitEnd=0.833 dur=1.167
reg("110118565334183", "Katana", "C3", 0.500)  -- hitEnd=0.683 dur=1.000
reg("73157373022947",  "Katana", "C4", 0.400)  -- hitEnd=0.567 dur=1.133
reg("90677144009172",  "Katana", "DF", 0.500)  -- hitEnd=0.667 dur=0.833
reg("118922256219489", "Katana", "DB", 0.433)  -- hitEnd=0.650 dur=0.917

-- naginata (6 attacks, 3 have 2-phase hits, EXACT from AnimationTimingCache)
-- phases=1: single hit window
reg("111079647061043", "Naginata", "C1", 0.517)              -- hitEnd=0.800 dur=1.000
reg("84150705528312",  "Naginata", "C3", 0.583)              -- hitEnd=0.783 dur=1.167
reg("73607084782296",  "Naginata", "DB", 0.500)              -- hitEnd=0.700 dur=1.250
-- phases=2: first hit at secStart, second hit at hitStart — BOTH need parry
-- hend = secEnd (phase 1 hitbox end) — used to calculate smart block duration
reg("140214388536474", "Naginata", "C2", 0.533, 0.917, 0.700)  -- sec=0.533-0.700 hit=0.917-1.167 dur=1.483 [precision-dump v0.2]
reg("134490218673713", "Naginata", "C4", 0.533, 1.017, 0.700)  -- sec=0.533-0.700 hit=1.017-1.250 dur=1.750 [precision-dump v0.2]
reg("93140146184990",  "Naginata", "DF", 0.517, 0.900, 0.683)  -- sec=0.517-0.683 hit=0.900-1.100 dur=1.450 [precision-dump v0.2]

-- pistol shots (ranged — hit = hitStart from AnimationTimingCache precision dump)
-- projectileSpeed=120, deflectWindow=0.18, parryOnly=true
reg("75953205836530",  "Pistol", "Aimed",  0.500, nil, nil, true)  -- committed, not feintable
reg("104632012512604", "Pistol", "PB",     0.383, nil, nil, true)  -- point blank, feintable
reg("131666888972439", "Pistol", "ConeR",  0.417, nil, nil, true)  -- burst right, feintable
reg("139485821309995", "Pistol", "ConeL",  0.417, nil, nil, true)  -- burst left, feintable
reg("117293287792270", "Pistol", "SO",     0.600, nil, nil, true)  -- standoff hold, feintable

-- v7301 guard engine: exact hitEnd windows (AnimationTimingCache) for hold timing
do
    local ext = {
        ["rbxassetid://97838375577779"]  = { 0.7333 },          -- Katana C1
        ["rbxassetid://112849345610605"] = { 0.8333 },          -- Katana C2
        ["rbxassetid://110118565334183"] = { 0.6833 },          -- Katana C3
        ["rbxassetid://73157373022947"]  = { 0.5667 },          -- Katana C4
        ["rbxassetid://90677144009172"]  = { 0.6667 },          -- Katana DF
        ["rbxassetid://118922256219489"] = { 0.6500 },          -- Katana DB
        ["rbxassetid://111079647061043"] = { 0.8000 },          -- Naginata C1
        ["rbxassetid://84150705528312"]  = { 0.7833 },          -- Naginata C3
        ["rbxassetid://73607084782296"]  = { 0.7000 },          -- Naginata DB
        ["rbxassetid://140214388536474"] = { 0.7000, 1.1667 },  -- Naginata C2  (secEnd, blade hitEnd)
        ["rbxassetid://134490218673713"] = { 0.7000, 1.2500 },  -- Naginata C4
        ["rbxassetid://93140146184990"]  = { 0.6833, 1.1000 },  -- Naginata DF
    }
    for id, win in pairs(ext) do
        local a = ATTACKS[id]
        if a then a.hitend = win[1]; a.hit2end = win[2] end
    end
end

-- v7322 dump metadata (WeaponData.Reach.Moves + AttackRules.LungeSpeed/CONFIG):
--   hitEnd / hit2End = exact last sample time of the blade/shaft hit window
--   reach / reach2   = max blade|shaft endpoint norm + body margin H, where
--                      H = Reach.Moves[key].Standing - max_s(lunge(s, hitEnd) + blade_norm(s))
--                      lunge(s, D) = integral of 5 + 15*exp(-2.5*u/D) du (ATTACK_LUNGE_MAX/MIN/DECAY)
do
    local meta = {
        ["97838375577779"] = { 0.7333, nil, 8.654, nil, 1.865, {{0.5500,4.74},{0.5667,5.36},{0.5833,6.09},{0.6000,6.61},{0.6167,6.79},{0.6333,6.66},{0.6500,6.55},{0.6667,6.42},{0.6833,6.28},{0.7000,6.15},{0.7167,6.03},{0.7333,5.93},{0.7333,5.93}}, nil, {{0.5500,-2.63,3.32,2.13,-1.42,1.68,-1.46},{0.5667,-3.42,4.07,-0.69,-1.10,1.15,-2.47},{0.5833,-3.06,3.36,-4.06,-0.33,0.38,-3.17},{0.6000,-1.28,1.52,-6.30,0.71,-0.42,-3.25},{0.6167,0.95,-0.18,-6.72,1.67,-0.97,-2.73},{0.6333,2.20,-1.38,-6.13,2.16,-1.26,-2.00},{0.6500,3.64,-2.11,-5.02,2.48,-1.37,-1.13},{0.6667,4.52,-2.53,-3.78,2.52,-1.39,-0.36},{0.6833,4.89,-2.75,-2.81,2.42,-1.38,0.19},{0.7000,4.95,-2.88,-2.23,2.28,-1.37,0.53},{0.7167,4.79,-3.00,-2.11,2.17,-1.39,0.65},{0.7333,4.59,-3.03,-2.21,2.12,-1.41,0.67}}, nil }, -- Katana.Combo1
        ["112849345610605"] = { 0.8333, nil, 7.877, nil, 1.217, {{0.5833,6.01},{0.6000,6.13},{0.6167,6.22},{0.6333,6.30},{0.6500,6.40},{0.6667,6.51},{0.6833,6.61},{0.7000,6.66},{0.7167,6.66},{0.7333,6.65},{0.7500,6.63},{0.7667,6.63},{0.7833,6.62},{0.8000,6.63},{0.8167,6.63},{0.8333,6.63},{0.8333,6.63}}, nil, {{0.5833,5.06,-1.87,2.64,2.62,-0.88,-0.54},{0.6000,5.79,-1.95,0.50,2.35,-0.84,-1.51},{0.6167,5.67,-1.99,-1.61,1.79,-0.74,-2.29},{0.6333,4.92,-1.97,-3.41,1.08,-0.56,-2.81},{0.6500,3.85,-1.75,-4.80,0.41,-0.24,-3.09},{0.6667,2.58,-1.30,-5.83,-0.19,0.16,-3.15},{0.6833,1.04,-0.56,-6.51,-0.78,0.58,-2.98},{0.7000,-0.34,0.42,-6.64,-1.23,0.92,-2.63},{0.7167,-1.36,1.44,-6.36,-1.51,1.18,-2.24},{0.7333,-2.18,2.35,-5.82,-1.69,1.39,-1.84},{0.7500,-2.75,3.05,-5.21,-1.78,1.53,-1.49},{0.7667,-3.07,3.51,-4.71,-1.80,1.63,-1.26},{0.7833,-3.15,3.70,-4.50,-1.78,1.70,-1.16},{0.8000,-3.12,3.75,-4.48,-1.75,1.74,-1.15},{0.8167,-3.05,3.75,-4.53,-1.72,1.78,-1.15},{0.8333,-2.98,3.70,-4.62,-1.70,1.80,-1.18}}, nil }, -- Katana.Combo2
        ["110118565334183"] = { 0.6833, nil, 8.370, nil, 1.031, {{0.5000,4.44},{0.5167,5.27},{0.5333,6.17},{0.5500,6.88},{0.5667,7.24},{0.5833,7.34},{0.6000,7.34},{0.6167,7.27},{0.6333,7.14},{0.6500,6.99},{0.6667,6.86},{0.6833,6.77},{0.6833,6.77}}, nil, {{0.5000,-3.54,0.31,2.67,-2.27,0.51,-1.25},{0.5167,-5.15,0.24,-1.08,-1.32,0.29,-2.62},{0.5333,-3.11,-0.04,-5.33,0.42,0.10,-3.20},{0.5500,1.19,-0.20,-6.77,2.08,0.06,-2.75},{0.5667,4.47,-0.05,-5.69,3.11,0.15,-1.80},{0.5833,6.08,0.13,-4.10,3.53,0.20,-0.86},{0.6000,6.82,0.12,-2.71,3.61,0.19,-0.11},{0.6167,7.07,0.03,-1.68,3.53,0.17,0.45},{0.6333,7.06,0.03,-1.06,3.39,0.18,0.83},{0.6500,6.95,0.07,-0.72,3.24,0.22,1.09},{0.6667,6.83,0.10,-0.57,3.14,0.24,1.26},{0.6833,6.74,0.14,-0.57,3.09,0.27,1.35}}, nil }, -- Katana.Combo3
        ["73157373022947"] = { 0.5667, nil, 9.417, nil, 2.395, {{0.4000,4.33},{0.4167,5.17},{0.4333,6.31},{0.4500,7.02},{0.4667,6.89},{0.4833,6.59},{0.5000,6.46},{0.5167,6.36},{0.5333,6.29},{0.5500,6.24},{0.5667,6.19}}, nil, {{0.4000,-2.64,-1.59,3.05,-2.24,-1.40,-1.06},{0.4167,-4.32,-2.84,0.10,-1.64,-0.82,-2.31},{0.4333,-3.50,-2.28,-4.73,-0.32,-0.07,-3.31},{0.4500,0.09,-0.44,-7.01,1.32,0.73,-3.24},{0.4667,2.34,1.31,-6.35,2.27,1.38,-2.22},{0.4833,3.23,2.25,-5.29,2.56,1.73,-1.25},{0.5000,4.05,2.65,-4.27,2.64,1.90,-0.47},{0.5167,4.56,2.93,-3.32,2.56,1.96,0.16},{0.5333,4.86,3.14,-2.45,2.41,1.96,0.66},{0.5500,5.04,3.28,-1.66,2.25,1.92,1.06},{0.5667,5.09,3.38,-0.98,2.06,1.87,1.39}}, nil }, -- Katana.Combo4
        ["90677144009172"] = { 0.6667, nil, 8.095, nil, 1.546, {{0.5000,5.96},{0.5167,6.05},{0.5333,6.11},{0.5500,6.13},{0.5667,6.18},{0.5833,6.22},{0.6000,6.28},{0.6167,6.34},{0.6333,6.41},{0.6500,6.48},{0.6667,6.55}}, nil, {{0.5000,5.56,1.61,1.42,2.82,0.24,-1.34},{0.5167,5.96,1.01,-0.32,2.29,0.23,-2.05},{0.5333,5.71,0.60,-2.07,1.62,0.28,-2.54},{0.5500,4.92,0.36,-3.64,0.89,0.36,-2.79},{0.5667,3.75,0.26,-4.91,0.17,0.44,-2.86},{0.5833,2.36,0.27,-5.75,-0.48,0.51,-2.75},{0.6000,0.92,0.35,-6.20,-1.01,0.58,-2.56},{0.6167,-0.35,0.47,-6.31,-1.40,0.63,-2.32},{0.6333,-1.39,0.60,-6.22,-1.67,0.66,-2.10},{0.6500,-2.22,0.70,-6.05,-1.87,0.63,-1.93},{0.6667,-2.79,0.74,-5.88,-2.00,0.56,-1.83}}, nil }, -- Katana.DashAttackForward
        ["118922256219489"] = { 0.6500, nil, 10.703, nil, 3.693, {{0.4333,4.58},{0.4500,4.71},{0.4667,4.99},{0.4833,5.38},{0.5000,5.84},{0.5167,6.28},{0.5333,6.63},{0.5500,6.87},{0.5667,6.98},{0.5833,7.01},{0.6000,6.98},{0.6167,6.93},{0.6333,6.89},{0.6500,6.83}}, nil, {{0.4333,2.61,-0.86,-3.66,2.50,-0.81,0.47},{0.4500,2.17,-0.75,-4.11,2.58,-0.82,0.00},{0.4667,1.79,-0.57,-4.62,2.60,-0.81,-0.58},{0.4833,1.35,-0.31,-5.20,2.43,-0.79,-1.25},{0.5000,0.87,-0.01,-5.78,2.08,-0.75,-1.90},{0.5167,0.41,0.25,-6.26,1.59,-0.71,-2.42},{0.5333,0.09,0.39,-6.62,1.09,-0.65,-2.75},{0.5500,-0.09,0.42,-6.85,0.69,-0.58,-2.92},{0.5667,-0.11,0.38,-6.97,0.46,-0.49,-2.98},{0.5833,0.01,0.30,-7.00,0.45,-0.44,-2.96},{0.6000,0.01,0.26,-6.97,0.55,-0.40,-2.93},{0.6167,-0.07,0.39,-6.92,0.59,-0.36,-2.91},{0.6333,-0.10,0.55,-6.86,0.59,-0.33,-2.89},{0.6500,-0.21,0.62,-6.80,0.56,-0.35,-2.85}}, nil }, -- Katana.DashAttackBackward
        ["111079647061043"] = { 0.8000, nil, 10.640, nil, 2.271, {{0.5167,6.75},{0.5333,7.23},{0.5500,7.76},{0.5667,8.19},{0.5833,8.37},{0.6000,8.32},{0.6167,8.17},{0.6333,7.96},{0.6500,7.71},{0.6667,7.46},{0.6833,7.23},{0.7000,7.05},{0.7167,6.92},{0.7333,6.82},{0.7500,6.74},{0.7667,6.68},{0.7833,6.64},{0.8000,6.61},{0.8000,6.61}}, nil, {{0.5167,-2.52,-1.29,-2.26,-5.51,-2.78,-2.73},{0.5333,-2.67,-1.39,-2.72,-5.60,-2.83,-3.60},{0.5500,-2.60,-1.51,-3.41,-5.33,-2.94,-4.82},{0.5667,-2.17,-1.59,-4.17,-4.54,-3.00,-6.13},{0.5833,-1.36,-1.51,-4.71,-3.27,-2.88,-7.14},{0.6000,-0.46,-1.19,-4.92,-1.88,-2.46,-7.72},{0.6167,0.35,-0.68,-4.89,-0.59,-1.74,-7.96},{0.6333,1.00,-0.06,-4.64,0.51,-0.84,-7.90},{0.6500,1.48,0.55,-4.24,1.37,0.09,-7.59},{0.6667,1.80,1.06,-3.75,2.02,0.93,-7.12},{0.6833,2.01,1.43,-3.26,2.49,1.56,-6.61},{0.7000,2.17,1.62,-2.85,2.86,1.93,-6.15},{0.7167,2.30,1.71,-2.53,3.18,2.12,-5.76},{0.7333,2.40,1.77,-2.25,3.46,2.28,-5.42},{0.7500,2.47,1.81,-2.01,3.69,2.40,-5.10},{0.7667,2.53,1.84,-1.80,3.89,2.50,-4.82},{0.7833,2.57,1.86,-1.63,4.06,2.59,-4.57},{0.8000,2.61,1.86,-1.48,4.22,2.66,-4.34}}, nil }, -- Naginata.Combo1
        ["140214388536474"] = { 0.7000, 1.1667, 6.407, 8.874, 0.478, {{0.5333,5.66},{0.5500,5.72},{0.5667,5.78},{0.5833,5.84},{0.6000,5.90},{0.6167,5.93},{0.6333,5.91},{0.6500,5.86},{0.6667,5.79},{0.6833,5.70},{0.7000,5.56}}, {{0.9167,7.85},{0.9333,8.10},{0.9500,8.30},{0.9667,8.40},{0.9833,8.25},{1.0000,7.94},{1.0167,7.78},{1.0333,7.79},{1.0500,7.80},{1.0667,7.82},{1.0833,7.84},{1.1000,7.87},{1.1167,7.89},{1.1333,7.92},{1.1500,7.94},{1.1667,7.96}}, {{0.5333,5.47,-0.83,1.23,0.99,-0.73,-2.38},{0.5500,5.63,-0.87,-0.49,0.27,-0.70,-2.58},{0.5667,5.29,-0.91,-2.13,-0.44,-0.65,-2.59},{0.5833,4.56,-0.94,-3.52,-1.08,-0.58,-2.43},{0.6000,3.59,-0.97,-4.58,-1.61,-0.49,-2.15},{0.6167,2.53,-0.94,-5.28,-2.03,-0.37,-1.82},{0.6333,1.51,-0.82,-5.65,-2.36,-0.20,-1.44},{0.6500,0.61,-0.64,-5.79,-2.58,0.00,-1.04},{0.6667,-0.12,-0.38,-5.78,-2.69,0.24,-0.67},{0.6833,-0.72,-0.06,-5.65,-2.72,0.49,-0.28},{0.7000,-1.18,0.37,-5.42,-2.66,0.75,0.13}}, {{0.9167,-4.08,2.08,-1.22,-7.02,3.49,-0.35},{0.9333,-3.66,1.84,-2.80,-6.70,3.29,-3.14},{0.9500,-2.79,1.12,-4.18,-5.57,2.25,-5.72},{0.9667,-1.62,-0.03,-4.98,-3.91,0.46,-7.42},{0.9833,-0.30,-1.14,-4.95,-1.93,-1.34,-7.91},{1.0000,0.83,-1.80,-4.36,-0.09,-2.51,-7.53},{1.0167,1.68,-2.03,-3.81,1.40,-2.98,-7.04},{1.0333,2.33,-2.10,-3.43,2.64,-3.12,-6.63},{1.0500,2.81,-2.13,-3.04,3.58,-3.20,-6.15},{1.0667,3.14,-2.15,-2.70,4.27,-3.24,-5.70},{1.0833,3.37,-2.14,-2.46,4.75,-3.23,-5.34},{1.1000,3.52,-2.12,-2.31,5.05,-3.17,-5.12},{1.1167,3.60,-2.08,-2.27,5.21,-3.08,-5.06},{1.1333,3.62,-2.02,-2.34,5.22,-2.96,-5.17},{1.1500,3.60,-1.95,-2.48,5.14,-2.80,-5.37},{1.1667,3.56,-1.86,-2.64,5.04,-2.61,-5.59}} }, -- Naginata.Combo2
        ["84150705528312"] = { 0.7833, nil, 11.135, nil, 2.205, {{0.5833,7.90},{0.6000,8.27},{0.6167,8.61},{0.6333,8.85},{0.6500,8.93},{0.6667,8.89},{0.6833,8.81},{0.7000,8.69},{0.7167,8.52},{0.7333,8.30},{0.7500,8.02},{0.7667,7.69},{0.7833,7.31},{0.7833,7.31}}, nil, {{0.5833,4.70,0.27,-0.45,7.85,0.42,0.77},{0.6000,4.22,0.14,-2.84,7.56,0.23,-3.35},{0.6167,2.89,-0.01,-4.58,5.70,-0.01,-6.46},{0.6333,1.38,-0.14,-5.47,3.42,-0.22,-8.16},{0.6500,0.15,-0.20,-5.71,1.55,-0.31,-8.79},{0.6667,-0.74,-0.19,-5.63,0.18,-0.28,-8.88},{0.6833,-1.46,-0.11,-5.42,-0.95,-0.14,-8.76},{0.7000,-2.05,0.02,-5.10,-1.90,0.07,-8.48},{0.7167,-2.53,0.18,-4.70,-2.71,0.34,-8.07},{0.7333,-2.92,0.35,-4.21,-3.40,0.64,-7.55},{0.7500,-3.21,0.50,-3.64,-3.99,0.93,-6.90},{0.7667,-3.42,0.62,-2.98,-4.48,1.18,-6.14},{0.7833,-3.50,0.68,-2.28,-4.84,1.36,-5.31}}, nil }, -- Naginata.Combo3
        ["134490218673713"] = { 0.7000, 1.2500, 6.931, 10.543, 1.039, {{0.5333,5.55},{0.5500,5.58},{0.5667,5.59},{0.5833,5.58},{0.6000,5.58},{0.6167,5.62},{0.6333,5.69},{0.6500,5.77},{0.6667,5.85},{0.6833,5.89},{0.7000,5.89}}, {{1.0167,7.62},{1.0333,8.03},{1.0500,8.47},{1.0667,8.80},{1.0833,9.01},{1.1000,9.20},{1.1167,9.38},{1.1333,9.50},{1.1500,9.41},{1.1667,9.18},{1.1833,8.99},{1.2000,8.84},{1.2167,8.73},{1.2333,8.66},{1.2500,8.61},{1.2500,8.61}}, {{0.5333,4.73,-1.50,-2.49,0.99,0.13,1.57},{0.5500,3.14,-1.35,-4.42,1.50,0.18,0.88},{0.5667,0.87,-1.17,-5.39,1.69,0.18,0.14},{0.5833,-0.90,-0.97,-5.42,1.67,0.17,-0.40},{0.6000,-1.63,-0.81,-5.28,1.68,0.15,-0.67},{0.6167,-1.49,-0.69,-5.37,1.75,0.12,-0.69},{0.6333,-0.86,-0.57,-5.59,1.83,0.06,-0.54},{0.6500,0.09,-0.47,-5.75,1.88,-0.01,-0.30},{0.6667,1.13,-0.40,-5.72,1.88,-0.06,-0.03},{0.6833,1.98,-0.34,-5.54,1.83,-0.09,0.21},{0.7000,2.40,-0.48,-5.35,1.88,-0.02,0.36}}, {{1.0167,-2.75,3.29,-0.79,-5.37,5.39,-0.40},{1.0333,-2.68,2.95,-2.59,-5.18,5.04,-3.49},{1.0500,-2.15,2.22,-4.18,-4.21,4.00,-6.17},{1.0667,-1.26,1.27,-5.21,-2.72,2.58,-7.96},{1.0833,-0.34,0.48,-5.67,-1.19,1.33,-8.83},{1.1000,0.41,0.01,-5.87,0.05,0.57,-9.18},{1.1167,1.12,-0.35,-5.95,1.20,0.03,-9.30},{1.1333,1.87,-0.90,-5.84,2.36,-0.70,-9.18},{1.1500,2.54,-1.55,-5.36,3.39,-1.59,-8.64},{1.1667,3.00,-2.09,-4.67,4.13,-2.37,-7.85},{1.1833,3.28,-2.35,-4.12,4.61,-2.79,-7.19},{1.2000,3.45,-2.33,-3.80,4.90,-2.78,-6.82},{1.2167,3.57,-2.19,-3.62,5.08,-2.57,-6.62},{1.2333,3.65,-2.11,-3.48,5.23,-2.48,-6.45},{1.2500,3.71,-2.10,-3.36,5.32,-2.46,-6.31}} }, -- Naginata.Combo4
        ["93140146184990"] = { 0.6830, 1.1000, 7.080, 9.697, 1.169, {{0.5167,4.99},{0.5333,5.17},{0.5500,5.39},{0.5667,5.61},{0.5833,5.79},{0.6000,5.89},{0.6167,5.91},{0.6333,5.87},{0.6500,5.78},{0.6667,5.59}}, {{0.9000,8.51},{0.9167,8.53},{0.9333,8.53},{0.9500,8.51},{0.9667,8.47},{0.9833,8.41},{1.0000,8.31},{1.0167,8.20},{1.0333,8.08},{1.0500,7.96},{1.0667,7.85},{1.0833,7.74},{1.1000,7.64},{1.1000,7.64}}, {{0.5167,4.56,1.98,-0.35,0.01,-0.54,-2.82},{0.5333,4.01,1.69,-2.79,-1.00,-1.12,-2.52},{0.5500,2.69,1.02,-4.56,-1.69,-1.54,-1.84},{0.5667,1.25,0.16,-5.47,-2.00,-1.78,-1.14},{0.5833,0.13,-0.75,-5.74,-2.08,-1.89,-0.55},{0.6000,-0.58,-1.56,-5.65,-2.02,-1.90,-0.09},{0.6167,-0.97,-2.17,-5.41,-1.91,-1.84,0.26},{0.6333,-1.16,-2.55,-5.16,-1.78,-1.77,0.51},{0.6500,-1.25,-2.66,-4.97,-1.66,-1.71,0.69},{0.6667,-1.33,-2.51,-4.81,-1.55,-1.66,0.88}}, {{0.9000,-4.73,-1.52,-2.04,-8.01,-2.29,-1.74},{0.9167,-3.80,-1.45,-3.52,-6.96,-2.30,-4.36},{0.9333,-2.48,-1.30,-4.56,-5.16,-2.19,-6.43},{0.9500,-1.10,-1.09,-5.09,-3.08,-1.98,-7.68},{0.9667,0.08,-0.84,-5.20,-1.19,-1.69,-8.21},{0.9833,0.97,-0.52,-5.08,0.30,-1.26,-8.30},{1.0000,1.57,-0.09,-4.84,1.40,-0.67,-8.17},{1.0167,1.96,0.38,-4.56,2.16,0.01,-7.91},{1.0333,2.18,0.85,-4.25,2.66,0.70,-7.60},{1.0500,2.29,1.27,-3.96,2.98,1.32,-7.26},{1.0667,2.31,1.61,-3.68,3.16,1.85,-6.94},{1.0833,2.30,1.87,-3.43,3.27,2.24,-6.65},{1.1000,2.29,2.02,-3.24,3.35,2.45,-6.42}} }, -- Naginata.DashAttackForward
        ["73607084782296"] = { 0.7000, nil, 12.708, nil, 4.506, {{0.5000,6.12},{0.5167,6.54},{0.5333,7.00},{0.5500,7.45},{0.5667,7.84},{0.5833,8.11},{0.6000,8.20},{0.6167,8.16},{0.6333,8.07},{0.6500,7.93},{0.6667,7.75},{0.6833,7.54},{0.7000,7.31}}, nil, {{0.5000,2.28,-1.64,-1.32,3.36,-2.69,-4.34},{0.5167,2.29,-1.68,-2.01,3.02,-2.62,-5.18},{0.5333,2.14,-1.64,-2.83,2.45,-2.40,-6.10},{0.5500,1.80,-1.49,-3.64,1.66,-2.04,-6.97},{0.5667,1.29,-1.25,-4.33,0.70,-1.57,-7.65},{0.5833,0.72,-0.97,-4.80,-0.27,-1.09,-8.03},{0.6000,0.21,-0.72,-4.98,-1.09,-0.69,-8.10},{0.6167,-0.13,-0.54,-4.97,-1.65,-0.41,-7.98},{0.6333,-0.29,-0.40,-4.88,-1.94,-0.20,-7.83},{0.6500,-0.25,-0.33,-4.76,-1.91,-0.10,-7.69},{0.6667,-0.02,-0.27,-4.60,-1.58,-0.01,-7.59},{0.6833,0.34,-0.19,-4.40,-1.05,0.11,-7.46},{0.7000,0.74,-0.13,-4.14,-0.41,0.22,-7.30}}, nil }, -- Naginata.DashAttackBackward
    }
    for id, m in pairs(meta) do
        local a = ATTACKS["rbxassetid://" .. id]
        if a then
            a.hitend = m[1]
            a.hit2end = m[2]
            a.reach = m[3]
            a.reach2 = m[4]
            a.h = m[5]
            a.curve = m[6]
            a.curve2 = m[7]
            a.seg = m[8]
            a.seg2 = m[9]
        end
    end
end

-- feints (ONLY the actual Feint animations from AnimationIds)
FEINTS["rbxassetid://83737448440439"]  = true  -- katana Feint
FEINTS["rbxassetid://119899342997198"] = true  -- naginata Feint
FEINTS["rbxassetid://114833738027447"] = true  -- pistol Feint

-- NON-COMBAT ANIMATIONS (from AnimationIds — dodge, block, clash, idle, walk, etc.)
-- these must NEVER trigger parry
local NON_COMBAT = {}
local function nc(id) NON_COMBAT["rbxassetid://" .. id] = true end

-- katana non-combat
nc("113834787612203")  -- Unsheathe (was wrongly "HA")
nc("87085232234816")   -- Block (was wrongly "HA2")
nc("135716418208995")  -- SheathedRollForward (was wrongly "LA")
nc("118745359066675")  -- RiposteExecutionSettle (was wrongly "SA")
nc("117231732378688")  -- Clash (was wrongly feint2)
nc("124922382801957")  -- DodgeBack (was wrongly feint3)
nc("90135887696057")   -- DodgeForward (was wrongly feint5)
nc("93148451507922")   -- BlockImpact (was wrongly feint6)
nc("127984225077746")  -- DodgeLeft (was wrongly feint7)
nc("135801963397777")  -- DodgeRight
nc("132139431449639")  -- SheathedIdle
nc("140534293344661")  -- SheathedWalk
nc("93456419412687")   -- SheathedRun
nc("98367074468549")   -- SheathedFall
nc("102948485705237")  -- SheathedJump
nc("131088113220696")  -- Idle (60s loop)
nc("127381537079921")  -- Walk (plays at 1.25x, also negative)
nc("99938350656055")   -- Sheathe
nc("111921614346967")  -- RiposteExecutionAttack (cinematic)
nc("98014212219448")   -- RiposteExecutionVictim (cinematic)
nc("78846759120004")   -- RiposteExecutionCamera
nc("132004916684201")  -- GuardBreakStunExhaustion
nc("102259327939475")  -- GuardBreakStunCombat
nc("115416293287105")  -- Deflect
nc("72901228566361")   -- Land
nc("98430145136547")   -- SheathedLand

-- naginata non-combat
nc("72791649468615")   -- Unsheathe (was wrongly "DB2")
nc("78914373953800")   -- Block (was wrongly "HA")
nc("72269977485648")   -- SheathedRollForward (was wrongly "LA")
nc("73584882423108")   -- SheathedFall (was wrongly "SC1")
nc("72116181909945")   -- SheathedWalk (was wrongly "SC2")
nc("108982867445607")  -- SheathedRun (was wrongly "SC3")
nc("73567919958489")   -- SheathedJump (was wrongly "QA")
nc("99921111568749")   -- Clash (was wrongly feint2)
nc("135685090911196")  -- DodgeForward (was wrongly feint3)
nc("105080522893297")  -- Deflect (was wrongly feint4)
nc("122190642580381")  -- DodgeBack
nc("126473800684261")  -- DodgeLeft
nc("120920193141561")  -- DodgeRight
nc("83123484294450")   -- BlockImpact
nc("123755245376527")  -- SheathedIdle
nc("128309666754677")  -- Idle
nc("123369329332879")  -- Walk
nc("74205416934725")   -- Sheathe
nc("95317759382731")   -- RiposteExecutionAttack
nc("119664205042082")  -- RiposteExecutionVictim
nc("122621311692322")  -- RiposteExecutionSettle
nc("94164919110766")   -- RiposteExecutionCamera
nc("108161244568043")  -- GuardBreakStunExhaustion
nc("92326148265035")   -- GuardBreakStunCombat
nc("117979371329165")  -- Land
nc("92380889220681")   -- SheathedLand

-- pistol non-combat (shots moved to ATTACKS — only utility/reaction anims here)
nc("88853390774918")   -- Pistol Block
nc("131466293672277")  -- Pistol Deflect
nc("120290689231168")  -- Pistol Clash
nc("104703493680529")  -- Pistol DodgeForward
nc("123592940038517")  -- Pistol DodgeBack
nc("86963674351448")   -- Pistol DodgeLeft
nc("92927020871867")   -- Pistol DodgeRight
nc("133355745432924")  -- Pistol Unsheathe
nc("134818276858191")  -- Pistol Sheathe
nc("136912244089713")  -- Pistol Idle
nc("72670461493090")   -- Pistol Walk
nc("121832169938358")  -- Pistol GuardBreakStun
nc("92514189454714")   -- Pistol SheathedIdle
nc("83845499820318")   -- Pistol SheathedWalk
nc("128918816836699")  -- Pistol SheathedRun
nc("82938946703192")   -- Pistol SheathedRollForward
nc("97418456663588")   -- Pistol SheathedJump
nc("99110557986784")   -- Pistol SheathedFall
nc("103166711497920")  -- Pistol SheathedLand
nc("98935850998569")   -- Pistol Land

-- SHEATHED_ANIMS: ONLY animations that play when weapon is sheathed
-- used by is_weapon_sheathed() to detect sheathed state — must NOT include drawn-weapon anims
local SHEATHED_ANIMS = {}
local function sh(id) SHEATHED_ANIMS["rbxassetid://" .. id] = true end
-- katana sheathed
sh("132139431449639")  -- SheathedIdle
sh("140534293344661")  -- SheathedWalk
sh("93456419412687")   -- SheathedRun
sh("98367074468549")   -- SheathedFall
sh("102948485705237")  -- SheathedJump
sh("98430145136547")   -- SheathedLand
sh("135716418208995")  -- SheathedRollForward
sh("99938350656055")   -- Sheathe (transition anim)
-- naginata sheathed
sh("123755245376527")  -- SheathedIdle
sh("72116181909945")   -- SheathedWalk
sh("108982867445607")  -- SheathedRun
sh("73584882423108")   -- SheathedFall
sh("73567919958489")   -- SheathedJump
sh("92380889220681")   -- SheathedLand
sh("72269977485648")   -- SheathedRollForward
sh("74205416934725")   -- Sheathe (transition anim)
-- pistol sheathed
sh("92514189454714")   -- SheathedIdle
sh("83845499820318")   -- SheathedWalk
sh("128918816836699")  -- SheathedRun
sh("99110557986784")   -- SheathedFall
sh("97418456663588")   -- SheathedJump
sh("103166711497920")  -- SheathedLand
sh("82938946703192")   -- SheathedRollForward
sh("134818276858191")  -- Sheathe (transition anim)

-- max attack reach per active weapon (includes lunge)
local WEAPON_RANGE = { Katana = 9, Naginata = 12, Pistol = 20, ["?"] = 10 }
local PISTOL_PROJ_SPEED = 120  -- projectile speed from RangedData
local SECBOX_RANGE = 7  -- naginata shaft/butt (phase 1) reach: ComboRange.secondary

-- v5.79 runtime-adaptive combat data: read the CURRENT game's own tables at load so
-- game updates (animation ids, hit windows, Reach rows, hitbox profiles/sizes, lunge
-- constants) are picked up automatically. Any failure keeps the baked v7322 data.
LUNGE_CFG = { max = 20, min = 5, decay = 2.5, stop = 4.4 }
FEINT_CFG = { commit_lead = 0.18 }
LIVE_HALF = { y = 0.33, z = 0.34 }
LIVE_PROFILES = {}
do
    pcall(function()
        local RS = game:GetService("ReplicatedStorage")
        local Shared = RS:FindFirstChild("Shared")
        local wd = RS:FindFirstChild("WeaponData")
        local CSys = RS:FindFirstChild("CombatSystem")
        local cfg = CSys and CSys:FindFirstChild("CombatConfig")
        if cfg then cfg = require(cfg) end
        local wrmInst = Shared and Shared:FindFirstChild("WeaponRigManager")
        if not wrmInst then wrmInst = RS:FindFirstChild("WeaponRigManager") end
        local wrm = wrmInst and require(wrmInst)
        local idsMod = Shared and Shared:FindFirstChild("AnimationIds")
        if idsMod then idsMod = require(idsMod) end
        local swordMod = wd and wd:FindFirstChild("SwordData")
        local poleMod = wd and wd:FindFirstChild("PolearmData")
        local sword = swordMod and require(swordMod)
        local pole = poleMod and require(poleMod)

        if type(cfg) == "table" then
            local function num(v, d) return (type(v) == "number" and v > 0) and v or d end
            LUNGE_CFG.max = num(cfg.ATTACK_LUNGE_MAX_SPEED, 20)
            LUNGE_CFG.min = num(cfg.ATTACK_LUNGE_MIN_SPEED, 5)
            LUNGE_CFG.decay = num(cfg.ATTACK_LUNGE_DECAY_RATE, 2.5)
            LUNGE_CFG.stop = num(cfg.LUNGE_STOP_DISTANCE, 4.4)
            local fcl = tonumber(cfg.FEINT_COMMIT_LEAD)
            if fcl and fcl > 0.05 and fcl < 0.60 then FEINT_CFG.commit_lead = fcl end
        end

        local function rig_size(weaponName, partName)
            if not (wrm and type(wrm.GetWeaponRigTemplate) == "function") then return nil end
            local ok, tmpl = pcall(wrm.GetWeaponRigTemplate, weaponName)
            if not ok or not tmpl then return nil end
            local part = tmpl:FindFirstChild(partName, true)
            if part and part:IsA("BasePart") then return part.Size end
            return nil
        end
        local ks = rig_size("Katana", "Hitbox")
        local ns = rig_size("Naginata", "Secbox")
        local ksx = (ks and ks.X and ks.X > 0.5) and ks.X or 4.13
        local nsx = (ns and ns.X and ns.X > 0.5) and ns.X or 5.755
        if ks and ks.Y and ks.Y > 0.05 and ks.Z and ks.Z > 0.05 then
            LIVE_HALF.y = ks.Y * 0.5
            LIVE_HALF.z = ks.Z * 0.5
        end

        local function beam_profile(beam, len)
            if type(beam) ~= "table" or type(beam.Segments) ~= "table" or len <= 0.05 then return nil end
            local total = 0
            for _, sg in ipairs(beam.Segments) do total = total + (tonumber(sg.LengthFraction) or 0) end
            if total <= 0 then return nil end
            local half = len * 0.5
            local dir = tonumber(beam.Direction) or 1
            local out = {}
            local cursor = -half
            local nseg = #beam.Segments
            for si, sg in ipairs(beam.Segments) do
                local frac = (tonumber(sg.LengthFraction) or 0) / total
                local segLen = len * frac
                local x1
                if si == nseg then x1 = half else x1 = cursor + segLen end
                local off = ((cursor + x1) * 0.5) * dir
                local lo, hi = off - segLen * 0.5, off + segLen * 0.5
                local fa = (half - hi) / len
                local fb = (half - lo) / len
                if fa < 0 then fa = 0 elseif fa > 1 then fa = 1 end
                if fb < 0 then fb = 0 elseif fb > 1 then fb = 1 end
                if fb > fa + 1e-4 then out[#out + 1] = { fa, fb, tonumber(sg.Scale) or 1 } end
                cursor = x1
            end
            if #out == 0 then return nil end
            table.sort(out, function(a, b) return a[1] < b[1] end)
            return out
        end
        if type(cfg) == "table" and type(cfg.MELEE_STEPPED_HITBOX_PROFILES) == "table" then
            local P = cfg.MELEE_STEPPED_HITBOX_PROFILES
            local kb = P.Katana and P.Katana.Hitbox
            local sb = P.Naginata and P.Naginata.Secbox
            local kp = beam_profile(kb, ksx)
            if kp then LIVE_PROFILES.katana = kp end
            local sp = beam_profile(sb, nsx)
            if sp then LIVE_PROFILES.shaft = sp end
        end

        if type(idsMod) == "table" and type(idsMod.Weapons) == "table" then
            for _, wn in ipairs({ "Katana", "Naginata", "Pistol" }) do
                local w = idsMod.Weapons[wn]
                local fid = w and w.Ids and w.Ids.Feint
                if type(fid) == "string" and #fid > 12 then FEINTS[fid] = true end
            end
            local timings = Shared and Shared:FindFirstChild("AnimationTimings")
            local attrs = timings and timings:GetAttributes() or {}
            local http = game:GetService("HttpService")
            local clips = {}
            for k, v in pairs(attrs) do
                local kstr = tostring(k)
                if kstr:sub(1, 3) == "id_" then
                    local data = v
                    if type(v) == "string" then
                        local okd, dec = pcall(function() return http:JSONDecode(v) end)
                        data = okd and dec or nil
                    end
                    if type(data) == "table" and type(data.markers) == "table" then
                        clips[kstr:sub(4)] = data.markers
                    end
                end
            end
            local function rows_from_flat(flat, ws, we)
                if type(flat) ~= "table" then return nil end
                local rows = {}
                local n = #flat
                local i = 1
                while i + 6 <= n do
                    local t = tonumber(flat[i])
                    if t and t >= ws - 0.002 and t <= we + 0.002 then
                        local row = { t, tonumber(flat[i + 1]) or 0, tonumber(flat[i + 2]) or 0,
                            tonumber(flat[i + 3]) or 0, tonumber(flat[i + 4]) or 0,
                            tonumber(flat[i + 5]) or 0, tonumber(flat[i + 6]) or 0 }
                        local prev = rows[#rows]
                        if prev and math.abs(prev[1] - t) < 0.0002 then
                            rows[#rows] = row
                        else
                            rows[#rows + 1] = row
                        end
                    end
                    i = i + 7
                end
                if #rows < 2 then return nil end
                table.sort(rows, function(a, b) return a[1] < b[1] end)
                return rows
            end
            local wspecs = {
                { weapon = "Katana", data = sword and sword.Katana },
                { weapon = "Naginata", data = pole and pole.Naginata },
            }
            local names = { { "Combo1", "C1" }, { "Combo2", "C2" }, { "Combo3", "C3" }, { "Combo4", "C4" },
                { "DashAttackForward", "DF" }, { "DashAttackBackward", "DB" } }
            for _, sp in ipairs(wspecs) do
                local w = idsMod.Weapons[sp.weapon]
                local wIds = w and w.Ids
                local wdta = sp.data
                if wIds and wdta and type(wdta.Reach) == "table" and type(wdta.Reach.Moves) == "table" then
                    for _, nm in ipairs(names) do
                        local aid = wIds[nm[1]]
                        local mv = wdta.Reach.Moves[nm[1]]
                        if type(aid) == "string" and mv then
                            local idn = aid:match("(%d+)$")
                            local mk = idn and clips[idn]
                            if mk and type(mk.hitStart) == "number" and type(mk.hitEnd) == "number" then
                                local two = type(mk.secStart) == "number" and type(mk.secEnd) == "number" and mk.secEnd <= mk.hitStart + 0.002
                                local a = { weapon = sp.weapon, name = nm[2], hit = mk.hitStart, hitend = mk.hitEnd }
                                if two then
                                    a.hit = mk.secStart; a.hitend = mk.secEnd
                                    a.hit2 = mk.hitStart; a.hit2end = mk.hitEnd
                                    a.seg = rows_from_flat(mv.Shaft, mk.secStart, mk.secEnd) or rows_from_flat(mv.Blade, mk.secStart, mk.secEnd)
                                    a.seg2 = rows_from_flat(mv.Blade, mk.hitStart, mk.hitEnd)
                                else
                                    a.seg = rows_from_flat(mv.Blade, mk.hitStart, mk.hitEnd)
                                end
                                if a.seg and (not two or a.seg2) then
                                    ATTACKS[aid] = a
                                end
                            end
                        end
                    end
                end
            end
        end
    end)
end

------------ combo chains (for combo predictor) ------------
local COMBO_CHAIN = {
    Katana   = { C1 = "C2", C2 = "C3", C3 = "C4" },  -- C4 = combo end
    Naginata = { C1 = "C2", C2 = "C3", C3 = "C4" },
}
-- reverse lookup: attack name -> timing data for prediction display
local ATTACK_BY_NAME = {}
for _, atk in pairs(ATTACKS) do ATTACK_BY_NAME[atk.weapon .. "." .. atk.name] = atk end

------------ combat constants (from RE: CombatConfig) ------------
-- BLOCK_ARC + DEFLECT_WINDOW confirmed from game code, others from RE analysis

------------ state ------------
local S = {
    parries  = 0, dodges = 0, feints = 0,
    last_p   = 0, last_d = 0,
    tracking = {},
    combat_ents = {}, ent_stamp = 0,
    fragments = {}, lore_items = {}, lore_positions = {}, lore_collected = {}, lore_sync_done = false,
    party_members = {}, esp_data = {}, conns = {},
    menu_open = false, running = true, fn = 0,
    -- arena (from game GUI: PitHud)
    in_arena          = false,
    in_arena_building = false,  -- inside the arena building (PvP off zone)
    arena_opp         = nil,    -- character of arena opponent (when WE fight)
    arena_fighters    = {},     -- set of characters currently in arena (when spectating)
    arena_mode        = "",     -- current pit mode (Team, Doubles, Crew, King, LMS, etc.)
    arena_check       = 0,
    -- exhaustion tracking (from CombatRemotes events)
    my_exhaustion     = 0,       -- own exhaustion (0-100, from ExhaustionChanged)
    enemy_exhaustion  = {},      -- player_name -> exhaustion value
    -- combo predictor (per-enemy tracking)
    combo_state       = {},      -- char_name -> { weapon, last_atk, time, next_pred }
    my_combo_next     = 1,       -- our next M1 combo index (1..4) from AttackConfirmed a3
    last_parry_atk    = {},      -- char_name -> { weapon, name } of the swing we actually parried
    feint_commit_lead = 0.18,    -- v7322 CombatConfig.FEINT_COMMIT_LEAD: late feint stays legal until 0.18s before contact
    counter_locked    = (C.auto_counter ~= true),  -- latched off when auto counter is disabled (survives config re-reads)
    my_weapon         = "?",     -- our detected weapon from animations
    -- (ghost tracking removed — game no longer has ghosts)
    -- approach velocity tracking per character
    ent_pos = {},  -- char_key -> {dist=, time=, closing=bool}
    -- pistol windup tracking (from PistolShotWindup remote)
    pistol_windups = {},  -- char -> { time=, parried= }
    -- npc scan cache (throttled workspace scan for ESP)
    npc_scan_stamp = 0,
    npc_cache = {},
    -- resurgence event
    resurgence_active = false,
    resurgence_phase  = nil,    -- current phase name
    resurgence_alive  = 0,      -- players alive
    resurgence_status = "WAITING",  -- WAITING, STARTING, ACTIVE, ENDED
    last_resurgence_end = nil,      -- tick() when last event ended
    server_kills = 0,               -- kills counted since we joined (via PlayerKilled event)
}
-- instance/token guard: if another REMNANT execution replaced us (singleton unhook failed
-- or getgenv differs), this instance must stop sending any input immediately.
S._env = nil
pcall(function() if type(getgenv) == "function" then S._env = getgenv() end end)
if S._env == nil then S._env = _G end
S.is_active = function()
    if not S.running then return false end
    if _VNY_SESSION ~= nil then
        local env = S._env
        if env ~= nil then
            local cur = nil
            pcall(function() cur = rawget(env, "_vny_remnant_session") end)
            if cur ~= _VNY_SESSION then return false end
        end
        if _G ~= nil and _G ~= env then
            local curg = nil
            pcall(function() curg = rawget(_G, "_vny_remnant_session") end)
            if curg ~= nil and curg ~= _VNY_SESSION then return false end
        end
    end
    return true
end

------------ utils ------------
local tick = tick
local fmt = string.format

local function alive(char)
    local h = char and char:FindFirstChildOfClass("Humanoid")
    return h and h.Health > 0, h
end

local function hrp(char)
    return char and char:FindFirstChild("HumanoidRootPart")
end

local function get_anim(char)
    local h = char:FindFirstChildOfClass("Humanoid")
    return h and h:FindFirstChildOfClass("Animator")
end

local function mag(a, b) return (a - b).Magnitude end

local function hp_col(pct)
    if pct > 0.6 then return T.pos elseif pct > 0.3 then return T.warn else return T.neg end
end


local function dbg(...)
    if C.debug then print("[vny:dbg]", ...) end
end

------------ arena detection (v0.2 PitHud rewrite) ------------------
-- PitHud structure (update_scan v1.0, 2026-12-24):
--   PitHud (ScreenGui, Enabled=false when outside pit building)
--     Glow (Frame) → Slice1-16 decorative
--     Strip (Frame) → main UI container
--       Header (TextLabel)      -- mode title
--       NameL (TextLabel)       -- left fighter name
--       NameR (TextLabel)       -- right fighter name
--       Winner (TextLabel)      -- winner announcement
--       Stage (TextLabel)       -- round/stage info
--       Main (TextLabel)        -- status text
--       Note (TextLabel)        -- additional info
--       Clock (Frame) → Time   -- match timer
--       Tag (Frame) → Text     -- tag label
--       Face1-16 (ImageLabel)   -- avatar thumbnails (team/ffa)
--       Pip1_1-8, Pip2_1-8      -- score pips
--       Card1-3 (TextButton)    -- vote/mode cards
--     Status (TextLabel)        -- queue status
--     StatusShadow (TextLabel)
--
-- fighter names: Strip.NameL and Strip.NameR (1v1)
-- multi-fighter modes: Face1-16 for team/LMS/king
-- no match = NameL.Text == "" or Strip not visible

-- one-shot PitHud structure dump (fires once per session when debug on)
local classify_pit_mode, pit_status_suffix, detect_arena_gui
do
local _pit_dumped = false

-- pit mode classification + arena detection + PvP-safe zones (v5.74 rewrite)
local PIT_MODES = {
    ["KING OF THE PIT"]   = { short = "KING", full = "King of the Pit",    color = "#f0a500" },
    ["KING"]              = { short = "KING", full = "King of the Pit",    color = "#f0a500" },
    ["LAST MAN STANDING"] = { short = "LMS",  full = "Last Man Standing",  color = "#e5484d" },
    ["LMS"]               = { short = "LMS",  full = "Last Man Standing",  color = "#e5484d" },
    ["CREW BATTLE"]       = { short = "CREW", full = "Crew Battle",        color = "#9775fa" },
    ["CREW"]              = { short = "CREW", full = "Crew Battle",        color = "#9775fa" },
    ["TEAM ELIMINATION"]  = { short = "TEAM", full = "Team Elimination",   color = "#4dabf7" },
    ["TEAM"]              = { short = "TEAM", full = "Team Elimination",   color = "#4dabf7" },
    ["DOUBLES"]           = { short = "2v2",  full = "Doubles",            color = "#4dabf7" },
    ["DUEL"]              = { short = "1v1",  full = "Duel",               color = "#e5484d" },
    ["THE PIT"]           = { short = "1v1",  full = "The Pit",            color = "#e5484d" },
    ["PIT"]               = { short = "1v1",  full = "The Pit",            color = "#e5484d" },
}
local PIT_MODE_KEYS = {}
for k in pairs(PIT_MODES) do PIT_MODE_KEYS[#PIT_MODE_KEYS + 1] = k end
table.sort(PIT_MODE_KEYS, function(a, b) return #a > #b end)

function classify_pit_mode(raw)
    if raw == nil or raw == "" then return nil end
    raw = string.upper(tostring(raw))
    if PIT_MODES[raw] then return PIT_MODES[raw] end
    for _, key in ipairs(PIT_MODE_KEYS) do
        if raw:find(key, 1, true) then return PIT_MODES[key] end
    end
    return { short = raw:sub(1, 8), full = raw, color = "#b5b5b5" }
end

local PIT_ROTATION_MODE = {
    King = "KING OF THE PIT", Crew = "CREW BATTLE", Team = "TEAM ELIMINATION",
    LMS = "LAST MAN STANDING", LMSCup = "LAST MAN STANDING",
    Doubles = "DOUBLES", DoublesCup = "DOUBLES", Duel = "DUEL", Pit = "DUEL",
}

local function pit_phase_label(phase)
    phase = tostring(phase or "")
    if phase == "Live" then return "LIVE" end
    if phase == "Countdown" then return "GET READY" end
    if phase == "Voting" then return "VOTING" end
    if phase == "Waiting" then return "WAITING" end
    return phase ~= "" and string.upper(phase) or ""
end

function pit_status_suffix()
    local phase = S.pit_phase or ""
    local secs = S.pit_seconds
    if phase ~= "" and type(secs) == "number" and (phase == "LIVE" or phase == "GET READY") then
        return string.format("%s %d:%02d", phase, math.floor(secs / 60), secs % 60)
    end
    return phase
end

local function read_pit_rotation()
    local rs = game:GetService("ReplicatedStorage")
    local raw = rs:GetAttribute("PitRotation")
    if type(raw) ~= "string" or raw == "" then return nil end
    local ok, data = pcall(function() return game:GetService("HttpService"):JSONDecode(raw) end)
    if ok and type(data) == "table" then return data end
    return nil
end

local function pit_pick_nearest(fighters)
    local best_char, best_dist = nil, nil
    local me = LP.Character
    local my_root = me and me:FindFirstChild("HumanoidRootPart")
    for ch in pairs(fighters) do
        if ch and ch.Parent then
            local r = ch:FindFirstChild("HumanoidRootPart")
            local h = ch:FindFirstChildOfClass("Humanoid")
            if r and h and (tonumber(h.Health) or 0) > 0 then
                local d = my_root and (r.Position - my_root.Position).Magnitude or 0
                if not best_dist or d < best_dist then
                    best_dist = d
                    best_char = ch
                end
            end
        end
    end
    return best_char
end

local function detect_arena_gui_inner()
    local now = tick()
    if now - S.arena_check < 0.35 then return end
    S.arena_check = now

    local pg = LP:FindFirstChild("PlayerGui")
    local pit_hud = pg and pg:FindFirstChild("PitHud")
    local hud_enabled = false
    if pit_hud and pit_hud:IsA("ScreenGui") then
        pcall(function() hud_enabled = pit_hud.Enabled end)
    end

    -- authoritative source: ReplicatedStorage.PitRotation JSON (server state)
    local data = read_pit_rotation()
    if data then
        S.pit_data = data
        S.pit_phase = pit_phase_label(data.phase)
        S.pit_seconds = type(data.seconds) == "number" and data.seconds or nil
        local mode_raw = data.mode
        if type(mode_raw) == "string" and mode_raw ~= "" then
            S.arena_mode = PIT_ROTATION_MODE[mode_raw] or string.upper(mode_raw)
        end
        S.in_arena_building = hud_enabled == true
        local fighters = {}
        local i_am_fighter, my_alive = false, false
        if type(data.fighters) == "table" then
            for _, f in ipairs(data.fighters) do
                if type(f) == "table" and f.id ~= nil then
                    local is_alive_f = f.alive ~= false
                    local p = Players:GetPlayerByUserId(f.id)
                    if p and p ~= LP and p.Character and is_alive_f then fighters[p.Character] = true end
                    if f.id == LP.UserId then
                        i_am_fighter = true
                        my_alive = is_alive_f
                    end
                end
            end
        end
        S.in_arena = i_am_fighter and my_alive
        if S.in_arena_building or i_am_fighter then
            S.arena_fighters = fighters
            S.arena_opp = pit_pick_nearest(fighters)
        else
            S.arena_fighters = {}
            S.arena_opp = nil
            S.arena_mode = ""
        end
        return
    end

    -- fallback for servers without PitRotation: parse visible PitHud texts
    S.pit_data = nil
    S.pit_phase = nil
    S.pit_seconds = nil
    S.in_arena_building = hud_enabled == true
    if not hud_enabled or not pit_hud then
        S.in_arena = false
        S.arena_opp = nil
        S.arena_fighters = {}
        if not hud_enabled then S.arena_mode = "" end
        return
    end

    local texts = {}
    pcall(function()
        for _, d in ipairs(pit_hud:GetDescendants()) do
            if (d:IsA("TextLabel") or d:IsA("TextButton")) and d.Visible then
                local txt = (d.Text or ""):match("^%s*(.-)%s*$")
                if txt ~= "" then texts[#texts + 1] = txt end
            end
        end
    end)

    local function match_key(up)
        if PIT_MODES[up] then return up end
        for _, k in ipairs(PIT_MODE_KEYS) do
            if up:find(k, 1, true) then return k end
        end
        return nil
    end

    local header_text = ""
    pcall(function()
        local hdr = pit_hud:FindFirstChild("Header", true)
        if hdr and hdr:IsA("TextLabel") and hdr.Visible and hdr.Text ~= "" then
            local up = string.upper((hdr.Text or ""):match("^%s*(.-)%s*$"))
            if match_key(up) then header_text = match_key(up) end
        end
    end)
    if header_text == "" then
        local best_len = 0
        for _, txt in ipairs(texts) do
            local key = match_key(string.upper(txt))
            if key and #key > best_len then
                best_len = #key
                header_text = key
            end
        end
    end
    S.arena_mode = header_text

    local function contains_name(txt, name)
        if type(name) ~= "string" or #name < 3 then return false end
        return string.find(string.lower(txt), string.lower(name), 1, true) ~= nil
    end

    local fighters = {}
    local i_am_fighting = false
    for _, txt in ipairs(texts) do
        if contains_name(txt, LP.Name) or contains_name(txt, LP.DisplayName) then
            i_am_fighting = true
        else
            for _, p in ipairs(Players:GetPlayers()) do
                if p ~= LP and (contains_name(txt, p.Name) or contains_name(txt, p.DisplayName)) then
                    if p.Character then fighters[p.Character] = true end
                end
            end
        end
    end
    if not i_am_fighting then
        pcall(function()
            for _, p in ipairs(Players:GetPlayers()) do
                if p ~= LP and p.Character then
                    local hl = p.Character:FindFirstChild("FragmentHighlight")
                    if hl and hl:IsA("Highlight") and hl.OutlineTransparency < 0.5 then
                        i_am_fighting = true
                        fighters[p.Character] = true
                        break
                    end
                end
            end
        end)
    end
    if not i_am_fighting and LP.Character then
        local drawn = LP.Character:GetAttribute("WeaponDrawn") == true
        if not drawn then
            for _, obj in ipairs(LP.Character:GetChildren()) do
                if obj:IsA("Tool") or (obj:IsA("Model") and obj.Name:find("Rig$")) then
                    drawn = true
                    break
                end
            end
        end
        if drawn then i_am_fighting = true end
    end
    local nearest = pit_pick_nearest(fighters)
    if i_am_fighting then
        S.in_arena = true
        S.arena_opp = nearest
        S.arena_fighters = fighters
    elseif next(fighters) ~= nil then
        S.in_arena = false
        S.arena_opp = nil
        S.arena_fighters = fighters
    else
        S.in_arena = false
        S.arena_opp = nil
        S.arena_fighters = {}
    end
end

-- PvP-safe zones: City street and Training are parry-open; Pit only its 2nd-floor
-- gallery (DuellingPitSafeZoneBarrier boxes) is safe; Sewer/Tunnel/Sanctuary/Cave/
-- Church zones are safe. Training overrides always.
local _tp_ctrl_ref = nil
local _tp_ctrl_next_try = 0
local function update_pvp_safe()
    local now = tick()
    local safe = false
    pcall(function()
        local map = workspace:FindFirstChild("Map")
        local funcs = map and map:FindFirstChild("Functionals")
        local zone_folder = funcs and funcs:FindFirstChild("1v1Zone")
        local barrier = zone_folder and zone_folder:FindFirstChild("DuellingPitSafeZoneBarrier")
        local ch = LP.Character
        local root = ch and ch:FindFirstChild("HumanoidRootPart")
        if barrier and root then
            local p = root.Position
            for _, part in ipairs(barrier:GetChildren()) do
                if part:IsA("BasePart") then
                    local lp = part.CFrame:PointToObjectSpace(p)
                    local hs = part.Size * 0.5
                    if math.abs(lp.X) <= hs.X and math.abs(lp.Y) <= hs.Y and math.abs(lp.Z) <= hs.Z then
                        safe = true
                        break
                    end
                end
            end
        end
    end)
    if not _tp_ctrl_ref and now >= _tp_ctrl_next_try then
        _tp_ctrl_next_try = now + 1.0
        pcall(function()
            local ps = LP:FindFirstChild("PlayerScripts")
            local ctrl = ps and ps:FindFirstChild("Controllers")
            local inst = ctrl and ctrl:FindFirstChild("TeleportController")
            if inst then _tp_ctrl_ref = require(inst) end
        end)
    end
    local zone = nil
    if _tp_ctrl_ref and _tp_ctrl_ref.GetCurrentZone then
        pcall(function()
            zone = _tp_ctrl_ref.GetCurrentZone(false)
            if (type(zone) ~= "string" or zone == "") and _tp_ctrl_ref.GetCurrentZone then
                local dst = _tp_ctrl_ref.GetCurrentZone(true)
                if type(dst) == "string" and dst ~= "" and _tp_ctrl_ref.IsInTransit and _tp_ctrl_ref.IsInTransit() then
                    zone = dst
                end
            end
        end)
    end
    local in_training = (LP:GetAttribute("IsInTrainingZone") == true)
    local zone_training = (type(zone) == "string" and zone == "Training")
    if type(zone) == "string" and zone ~= "" then
        S.current_zone = zone
        if zone ~= "City" and zone ~= "Training" then safe = true end
    end
    if in_training or zone_training then safe = false end
    S.pvp_safe = safe
end

function detect_arena_gui()
    detect_arena_gui_inner()
    update_pvp_safe()
end
end

------------ threat + weapon state ------------
-- walk speed estimate (roblox default = 16). used for threat range calc

-- facing dot: how much the enemy is facing toward target_pos (1=directly, 0=perpendicular, -1=away)
-- flattened to XZ plane (Y irrelevant for melee facing)
local function facing_dot(enemy_hrp, target_pos)
    local look = enemy_hrp.CFrame.LookVector
    local to_target = target_pos - enemy_hrp.Position
    local lx, lz = look.X, look.Z
    local tx, tz = to_target.X, to_target.Z
    local l_len = math.sqrt(lx * lx + lz * lz)
    local t_len = math.sqrt(tx * tx + tz * tz)
    if l_len < 0.001 or t_len < 0.001 then return 1 end  -- overlapping = assume threat
    return (lx * tx + lz * tz) / (l_len * t_len)
end

-- prediction-based threat gate: will this attack actually reach us?
-- uses max_dot (peak facing during wind-up) to handle spinners
-- prediction-based: will this attack reach us when it lands?
-- uses closing speed + dash lunge to predict distance at hit time
local function lunge_travel(t, d)
    -- live AttackRules.LungeSpeed integral: min + (max-min)*exp(-decay*u/d) studs/s
    -- (LUNGE_CFG is refreshed at load from the game's current CombatConfig)
    local lmax = (LUNGE_CFG and LUNGE_CFG.max) or 20
    local lmin = (LUNGE_CFG and LUNGE_CFG.min) or 5
    local ldec = (LUNGE_CFG and LUNGE_CFG.decay) or 2.5
    if ldec <= 0 then ldec = 2.5 end
    if t <= 0 then return 0 end
    if type(d) ~= "number" or d <= 0.01 then return lmin * t end
    if t <= d then
        return lmin * t + (lmax - lmin) * d / ldec * (1 - math.exp(-ldec * t / d))
    end
    return lmin * d + (lmax - lmin) * d / ldec * (1 - math.exp(-ldec)) + (lmin + (lmax - lmin) * math.exp(-ldec)) * (t - d)
end

local function contact_from_curve(dist, curve, h, tp, spd, approach, lunge_d, max_close)
    -- Earliest hitbox sample where predicted distance <= blade/shaft radial reach + body margin.
    -- curve = dump Reach samples {clip_time, max endpoint norm}; lunge closing uses dump law.
    if not curve or #curve == 0 then return nil end
    if not spd or spd <= 0.05 then spd = 1 end
    local close = approach or 0
    if close < 0 then close = 0 elseif close > 24 then close = 24 end
    local d0 = 0
    local tpc = tp
    if lunge_d and lunge_d > 0 then
        if tpc > lunge_d then tpc = lunge_d end
        if tpc < 0 then tpc = 0 end
        d0 = lunge_travel(tpc, lunge_d)
    end
    local c_h = h or 0
    for i = 1, #curve do
        local s = curve[i][1]
        local r = curve[i][2]
        if s >= tp - 0.02 then
            local dt = (s - tp) / spd
            if dt < 0 then dt = 0 end
            local closing = 0
            if close > 0 then
                closing = close * dt
                if lunge_d and lunge_d > 0 then
                    local s2 = s
                    if s2 > lunge_d then s2 = lunge_d end
                    local lr = lunge_travel(s2, lunge_d) - d0
                    if lr < 0 then lr = 0 end
                    if closing > lr then closing = lr end
                end
            end
            if max_close and closing > max_close then closing = max_close end
            if dist - closing <= r + c_h then
                return dt
            end
        end
    end
    return nil
end

local function contact_from_sweep(lx, ly, lz, curve, h, tp, spd, approach, lunge_d, max_close)
    -- Directional sweep test: our root in attacker local space (lx,ly,lz), blade segment
    -- endpoints per sample from WeaponData.Reach; attacker lunge shifts local z by closing.
    if not curve or #curve == 0 then return nil end
    if not spd or spd <= 0.05 then spd = 1 end
    local close = approach or 0
    if close < 0 then close = 0 elseif close > 24 then close = 24 end
    local d0 = 0
    local tpc = tp
    if lunge_d and lunge_d > 0 then
        if tpc > lunge_d then tpc = lunge_d end
        if tpc < 0 then tpc = 0 end
        d0 = lunge_travel(tpc, lunge_d)
    end
    local c_h = h or 0
    local hh = c_h * c_h
    for i = 1, #curve do
        local sm = curve[i]
        local s = sm[1]
        if s >= tp - 0.02 then
            local dt = (s - tp) / spd
            if dt < 0 then dt = 0 end
            local closing = 0
            if close > 0 then
                closing = close * dt
                if lunge_d and lunge_d > 0 then
                    local s2 = s
                    if s2 > lunge_d then s2 = lunge_d end
                    local lr = lunge_travel(s2, lunge_d) - d0
                    if lr < 0 then lr = 0 end
                    if closing > lr then closing = lr end
                end
            end
            if max_close and closing > max_close then closing = max_close end
            local pz = lz + closing
            local x1, y1, z1 = sm[2], sm[3], sm[4]
            local dx, dy, dz = sm[5] - x1, sm[6] - y1, sm[7] - z1
            local px, py, pz2 = lx - x1, ly - y1, pz - z1
            local len2 = dx * dx + dy * dy + dz * dz
            local tt = 0
            if len2 > 1e-9 then
                tt = (px * dx + py * dy + pz2 * dz) / len2
                if tt < 0 then tt = 0 elseif tt > 1 then tt = 1 end
            end
            local qx, qy, qz = px - dx * tt, py - dy * tt, pz2 - dz * tt
            if qx * qx + qy * qy + qz * qz <= hh then
                return dt
            end
        end
    end
    return nil
end

local function contact_from_sweep_box(ctx, curve, tp, spd, approach, lunge_d, pad_extra, max_close)
    -- Exact segment vs body AABB test: blade/shaft centerline endpoints from Reach
    -- samples are moved to world space (attacker root + lunge forward shift), rotated
    -- around the attacker by the measured yaw rate (ctx.om rad/s) for the future sample
    -- time, drifted by lateral relative velocity (ctx.latx/latz), then tested into our
    -- root-local body box. Naginata's long pole amplifies root yaw drift by several
    -- studs per 100ms, so a static-yaw sweep misses late contacts and an early yaw flick
    -- over-predicts; extrapolating the yaw rate fixes both directions.
    if not curve or #curve == 0 or not ctx then return nil end
    if not spd or spd <= 0.05 then spd = 1 end
    local close = approach or 0
    if close < 0 then close = 0 elseif close > 24 then close = 24 end
    local om = ctx.om or 0
    if om > 12 then om = 12 elseif om < -12 then om = -12 end
    local latx, latz = ctx.latx or 0, ctx.latz or 0
    local latm = math.sqrt(latx * latx + latz * latz)
    if latm > 16 then latx = latx * 16 / latm; latz = latz * 16 / latm end
    local d0 = 0
    local tpc = tp
    if lunge_d and lunge_d > 0 then
        if tpc > lunge_d then tpc = lunge_d end
        if tpc < 0 then tpc = 0 end
        d0 = lunge_travel(tpc, lunge_d)
    end
    local ax, ay, az = ctx.ax, ctx.ay, ctx.az
    local arx, ary, arz = ctx.arx, ctx.ary, ctx.arz
    local aux, auy, auz = ctx.aux, ctx.auy, ctx.auz
    local alx, aly, alz = ctx.alx, ctx.aly, ctx.alz
    local qx, qy, qz = ctx.qx, ctx.qy, ctx.qz
    local qrx, qry, qrz = ctx.qrx, ctx.qry, ctx.qrz
    local qux, quy, quz = ctx.qux, ctx.quy, ctx.quz
    local qlx, qly, qlz = ctx.qlx, ctx.qly, ctx.qlz
    local pad = pad_extra or 0
    local minx, maxx, miny, maxy, minz, maxz = ctx.minx - pad, ctx.maxx + pad, ctx.miny - pad, ctx.maxy + pad, ctx.minz - pad, ctx.maxz + pad
    for i = 1, #curve do
        local sm = curve[i]
        local s = sm[1]
        if s >= tp - 0.02 then
            local dt = (s - tp) / spd
            if dt < 0 then dt = 0 elseif dt > 0.6 then dt = 0.6 end
            local closing = 0
            if close > 0 then
                closing = close * dt
                if lunge_d and lunge_d > 0 then
                    local s2 = s
                    if s2 > lunge_d then s2 = lunge_d end
                    local lr = lunge_travel(s2, lunge_d) - d0
                    if lr < 0 then lr = 0 end
                    if closing > lr then closing = lr end
                end
            end
            if max_close and closing > max_close then closing = max_close end
            local x1, y1, z1 = sm[2], sm[3], sm[4]
            local x2, y2, z2 = sm[5], sm[6], sm[7]
            local fld = closing
            -- world endpoints: root + R*x + U*y + L*(closing - z)
            local w1x = ax + arx * x1 + aux * y1 + alx * (fld - z1)
            local w1y = ay + ary * x1 + auy * y1 + aly * (fld - z1)
            local w1z = az + arz * x1 + auz * y1 + alz * (fld - z1)
            local w2x = ax + arx * x2 + aux * y2 + alx * (fld - z2)
            local w2y = ay + ary * x2 + auy * y2 + aly * (fld - z2)
            local w2z = az + arz * x2 + auz * y2 + alz * (fld - z2)
            -- yaw extrapolation around world up through the attacker root
            local th = om * dt
            if th ~= 0 then
                local ct, st = math.cos(th), math.sin(th)
                local d1x, d1z = w1x - ax, w1z - az
                w1x = ax + d1x * ct + d1z * st
                w1z = az - d1x * st + d1z * ct
                local d2x, d2z = w2x - ax, w2z - az
                w2x = ax + d2x * ct + d2z * st
                w2z = az - d2x * st + d2z * ct
            end
            -- lateral relative drift (strafing attacker / moving defender)
            if latx ~= 0 or latz ~= 0 then
                w1x = w1x + latx * dt
                w1z = w1z + latz * dt
                w2x = w2x + latx * dt
                w2z = w2z + latz * dt
            end
            -- into our root local space (x=R, y=U, z=-L)
            local dx1, dy1, dz1 = w1x - qx, w1y - qy, w1z - qz
            local ax1 = dx1 * qrx + dy1 * qry + dz1 * qrz
            local ay1 = dx1 * qux + dy1 * quy + dz1 * quz
            local az1 = -(dx1 * qlx + dy1 * qly + dz1 * qlz)
            local dx2, dy2, dz2 = w2x - qx, w2y - qy, w2z - qz
            local bx1 = dx2 * qrx + dy2 * qry + dz2 * qrz
            local by1 = dx2 * qux + dy2 * quy + dz2 * quz
            local bz1 = -(dx2 * qlx + dy2 * qly + dz2 * qlz)
            -- slab test segment A->B against root-local body box
            local tmin, tmax = 0, 1
            local sdx, sdy, sdz = bx1 - ax1, by1 - ay1, bz1 - az1
            local hit = true
            if math.abs(sdx) < 1e-9 then
                if ax1 < minx or ax1 > maxx then hit = false end
            else
                local ta, tb = (minx - ax1) / sdx, (maxx - ax1) / sdx
                if ta > tb then ta, tb = tb, ta end
                if ta > tmin then tmin = ta end
                if tb < tmax then tmax = tb end
                if tmin > tmax then hit = false end
            end
            if hit then
                if math.abs(sdy) < 1e-9 then
                    if ay1 < miny or ay1 > maxy then hit = false end
                else
                    local ta, tb = (miny - ay1) / sdy, (maxy - ay1) / sdy
                    if ta > tb then ta, tb = tb, ta end
                    if ta > tmin then tmin = ta end
                    if tb < tmax then tmax = tb end
                    if tmin > tmax then hit = false end
                end
            end
            if hit then
                if math.abs(sdz) < 1e-9 then
                    if az1 < minz or az1 > maxz then hit = false end
                else
                    local ta, tb = (minz - az1) / sdz, (maxz - az1) / sdz
                    if ta > tb then ta, tb = tb, ta end
                    if ta > tmin then tmin = ta end
                    if tb < tmax then tmax = tb end
                    if tmin > tmax then hit = false end
                end
            end
            if hit then return dt end
        end
    end
    return nil
end

local function should_parry_attack(dist, reach, t_start, t_end, approach, close_cap)
    -- reach = dump-derived static contact reach (blade/shaft endpoint norm + body margin)
    -- close_cap = remaining lunge travel from the current clip time to hitEnd (lunge_travel)
    local close = approach or 0
    if close < 0 then close = 0 elseif close > 24 then close = 24 end
    local cap = close_cap or 0
    if cap < 0 then cap = 0 end
    if dist - math.min(close * t_start, cap) <= reach then
        -- In reach when the hit window opens: contact may land anywhere inside the
        -- active sweep window. The press+refresh coverage spans [-lead, +0.316-lead]
        -- around the predicted contact, so centre long windows by shifting the
        -- prediction later (max 0.04s keeps a >=30ms early margin).
        local wlen = (t_end or t_start) - t_start
        local shift = 0
        if wlen > 0.228 then
            shift = math.min(0.025, 0.5 * wlen - 0.114)
        end
        return true, t_start + shift
    end
    if close > 0.5 and t_end and t_end > t_start and cap > 0 then
        if dist - math.min(close * t_end, cap) <= reach then
            local need = dist - reach
            if need < 0 then need = 0 end
            local t_cross = need / close
            if t_cross < t_start then t_cross = t_start end
            if t_cross > t_end then t_cross = t_end end
            return true, t_cross
        end
    end
    return false, nil
end
-- approach velocity: track if enemy is closing on us
local function update_approach(ek, dist, now)
    local prev = S.ent_pos[ek]
    local closing_speed = 0
    if prev then
        if (now - prev.time) > 0.01 then
            closing_speed = (prev.dist - dist) / (now - prev.time)
        end
        prev.dist = dist; prev.time = now; prev.speed = closing_speed
    else
        S.ent_pos[ek] = { dist = dist, time = now, speed = closing_speed }
    end
    return closing_speed
end

-- face attacker: smooth by default, instant snap for imminent hits
local FACE_LERP = 0.15
local function face_apply(my_hrp, enemy_hrp, snap)
    if not C.face_enemy then return end
    local mp = my_hrp.Position
    local ep = enemy_hrp.Position
    local dir = Vector3.new(ep.X - mp.X, 0, ep.Z - mp.Z)
    if dir.Magnitude < 0.1 then return end
    local target_cf = CFrame.new(mp, mp + dir)
    if snap or C.instant_face then
        my_hrp.CFrame = target_cf
    else
        my_hrp.CFrame = my_hrp.CFrame:Lerp(target_cf, FACE_LERP)
    end
end
local function smooth_face(my_hrp, enemy_hrp) face_apply(my_hrp, enemy_hrp, false) end
local function snap_face(my_hrp, enemy_hrp) face_apply(my_hrp, enemy_hrp, true) end

local _sheathe_cache = { v = false, t = 0 }
local function is_weapon_sheathed()
    local now = tick()
    if now - _sheathe_cache.t < 0.10 then return _sheathe_cache.v end
    _sheathe_cache.t = now
    local char = LP.Character
    if not char then _sheathe_cache.v = false; return false end
    -- primary: @WeaponDrawn attribute (reliable, server-authoritative)
    local ok_a, drawn = pcall(char.GetAttribute, char, "WeaponDrawn")
    if ok_a and drawn ~= nil then
        _sheathe_cache.v = not drawn
        return not drawn
    end
    -- fallback: animation check (in case attribute not set yet)
    local anim = get_anim(char)
    if not anim then _sheathe_cache.v = false; return false end
    local ok, tracks = pcall(anim.GetPlayingAnimationTracks, anim)
    if not ok then _sheathe_cache.v = false; return false end
    for _, t in ipairs(tracks) do
        if t.Animation and SHEATHED_ANIMS[t.Animation.AnimationId] then
            _sheathe_cache.v = true; return true
        end
    end
    _sheathe_cache.v = false; return false
end

------------ parry flash (visual feedback) ------------
local parry_flash_frame = nil
local _flash_sg = nil

local function _ensure_flash()
    if parry_flash_frame then return end
    local sg = Instance.new("ScreenGui")
    sg.Name = "PF"; sg.IgnoreGuiInset = true; sg.DisplayOrder = 9999
    sg.Parent = gui_parent or game:GetService("CoreGui")
    _flash_sg = sg
    local f = Instance.new("Frame")
    f.Size = UDim2.new(1, 0, 1, 0)
    f.BackgroundColor3 = Color3.fromRGB(76, 195, 138)
    f.BorderSizePixel = 0; f.BackgroundTransparency = 1
    f.Parent = sg
    parry_flash_frame = f
end

local function flash_parry()
    if not C.parry_visual then return end
    _ensure_flash()
    parry_flash_frame.BackgroundColor3 = Color3.fromRGB(76, 195, 138)
    parry_flash_frame.BackgroundTransparency = 0.7
    game:GetService("TweenService"):Create(parry_flash_frame,
        TweenInfo.new(0.3, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
        { BackgroundTransparency = 1 }):Play()
end

local function flash_color(color, strength)
    if not C.parry_visual then return end
    _ensure_flash()
    parry_flash_frame.BackgroundColor3 = color
    parry_flash_frame.BackgroundTransparency = strength or 0.7
    game:GetService("TweenService"):Create(parry_flash_frame,
        TweenInfo.new(0.35, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
        { BackgroundTransparency = 1 }):Play()
end

-- game's own deflect vignette (PlayerGui.DeflectVignette) pulses on every deflect.
-- keep it tied to the same "parry flash" toggle so OFF really means no screen flash.
S.sync_parry_visual = function()
    local pg = LP:FindFirstChild("PlayerGui")
    local vig = pg and pg:FindFirstChild("DeflectVignette")
    if vig then
        local want = C.parry_visual == true
        if vig.Enabled ~= want then pcall(function() vig.Enabled = want end) end
    end
    if not C.parry_visual and parry_flash_frame and parry_flash_frame.BackgroundTransparency ~= 1 then
        pcall(function() parry_flash_frame.BackgroundTransparency = 1 end)
    end
end

task.spawn(function()
    while S.running do
        S.sync_parry_visual()
        task.wait(0.15)
    end
end)

------------ input ------------

------------ mobile: touch_reset + button discovery ------------
-- resets LastInputType to Touch after VIM mouse/key events
-- prevents Roblox from switching mobile layout to PC
-- deferred so it doesn't cancel ongoing block hold
local function touch_reset()
    if not _isMobile or not VIM then return end
    task.defer(function()
        local ok = pcall(function()
            VIM:SendTouchEvent(999, 0, 1, 1)
            VIM:SendTouchEvent(999, 2, 1, 1)
        end)
        if not ok then
            pcall(function()
                VIM:SendTouchEvent(999, Enum.UserInputState.Begin, Vector2.new(1, 1))
                VIM:SendTouchEvent(999, Enum.UserInputState.End, Vector2.new(1, 1))
            end)
        end
    end)
end

-- discover game's touch buttons (CAS + GUI + TouchControls)
-- game uses custom TouchControls ScreenGui, NOT CAS for combat
local _mob = { block = nil, dodge = nil, equip = nil, ready = false }

-- v5.65: retry discovery while block button is missing (TouchControls can appear late,
-- e.g. after spawn/respawn or after the first UI rebuild)
if _isMobile then
    task.spawn(function()
        task.wait(6)
        while S.running and _mob.block == nil do
            local pg2 = LP:FindFirstChild("PlayerGui")
            if pg2 then
                pcall(function()
                    local tc = pg2:FindFirstChild("TouchControls")
                    local roots = {}
                    if tc then roots[#roots + 1] = tc end
                    for _, sg in ipairs(pg2:GetChildren()) do
                        if sg:IsA("ScreenGui") and sg.Name ~= "TouchControls" then roots[#roots + 1] = sg end
                    end
                    for _, root in ipairs(roots) do
                        for _, d in ipairs(root:GetDescendants()) do
                            if d:IsA("GuiObject") and d.Visible and d.AbsoluteSize.X > 20 and d.AbsoluteSize.Y > 20 then
                                local n = d.Name:lower()
                                if not _mob.block and (n:match("block") or n:match("guard") or n:match("parry") or n:match("defend")) then
                                    _mob.block = d
                                elseif not _mob.dodge and (n:match("dodge") or n:match("roll") or n:match("dash")) then
                                    _mob.dodge = d
                                elseif not _mob.equip and (n:match("equip") or n:match("sheathe") or n:match("weapon") or n:match("draw")) then
                                    _mob.equip = d
                                end
                            end
                        end
                        if _mob.block then break end
                    end
                end)
            end
            if _mob.block then break end
            task.wait(1.5)
        end
        _mob.ready = true
    end)
end

if _isMobile then
    task.spawn(function()
        task.wait(4)

        local pg = LP:FindFirstChild("PlayerGui")
        if not pg then _mob.ready = true; return end

        -- scan TouchControls first (game's custom mobile input system, 144+ elements)
        -- these are GuiObjects (ImageLabel/Frame), not GuiButtons
        pcall(function()
            local tc = pg:FindFirstChild("TouchControls")
            if not tc then dbg("[mob] no TouchControls gui"); return end
            for _, d in pairs(tc:GetDescendants()) do
                if d:IsA("GuiObject") and d.Visible and d.AbsoluteSize.X > 20 and d.AbsoluteSize.Y > 20 then
                    local n = d.Name:lower()
                    if not _mob.block and (n:match("block") or n:match("guard") or n:match("parry") or n:match("defend")) then
                        _mob.block = d; dbg("[mob] TC block: " .. d:GetFullName())
                    elseif not _mob.dodge and (n:match("dodge") or n:match("roll") or n:match("dash")) then
                        _mob.dodge = d; dbg("[mob] TC dodge: " .. d:GetFullName())
                    elseif not _mob.equip and (n:match("equip") or n:match("sheathe") or n:match("weapon") or n:match("draw")) then
                        _mob.equip = d; dbg("[mob] TC equip: " .. d:GetFullName())
                    end
                end
            end
        end)

        -- scan all PlayerGui ScreenGuis (GuiObjects, not just GuiButtons)
        if not _mob.block or not _mob.dodge then
            pcall(function()
                for _, sg in pairs(pg:GetChildren()) do
                    if not sg:IsA("ScreenGui") or sg.Name == "TouchControls" then continue end
                    for _, d in pairs(sg:GetDescendants()) do
                        if not d:IsA("GuiObject") or not d.Visible then continue end
                        if d.AbsoluteSize.X < 20 or d.AbsoluteSize.Y < 20 then continue end
                        local n = d.Name:lower()
                        if not _mob.block and (n:match("block") or n:match("guard") or n:match("parry") or n:match("defend")) then
                            _mob.block = d; dbg("[mob] GUI block: " .. d:GetFullName())
                        elseif not _mob.dodge and (n:match("dodge") or n:match("roll") or n:match("dash")) then
                            _mob.dodge = d; dbg("[mob] GUI dodge: " .. d:GetFullName())
                        elseif not _mob.equip and (n:match("equip") or n:match("sheathe") or n:match("weapon") or n:match("draw")) then
                            _mob.equip = d; dbg("[mob] GUI equip: " .. d:GetFullName())
                        end
                    end
                end
            end)
        end

        _mob.ready = true
        local method = _inputDispatcher and "DISPATCHER" or ((_mob.block or _mob.dodge) and "TOUCH" or "VIM")
        dbg(string.format("[mob] input=%s dispatcher=%s block=%s dodge=%s equip=%s",
            method, tostring(_inputDispatcher ~= nil),
            _mob.block and _mob.block.Name or "-",
            _mob.dodge and _mob.dodge.Name or "-",
            _mob.equip and _mob.equip.Name or "-"))
    end)
end

------------ mobile: native touch simulation on discovered buttons ------------
local T_BLOCK, T_DODGE, T_EQUIP = 100, 101, 102

local function btn_center(btn)
    local p = btn.AbsolutePosition
    local s = btn.AbsoluteSize
    return p.X + s.X * 0.5, p.Y + s.Y * 0.5
end

local function mob_touch_down(btn, tid)
    if not btn or not VIM then return false end
    local cx, cy = btn_center(btn)
    local ok = pcall(function() VIM:SendTouchEvent(tid, 0, cx, cy) end)
    if not ok then pcall(function() VIM:SendTouchEvent(tid, Enum.UserInputState.Begin, Vector2.new(cx, cy)) end) end
    return true
end

local function mob_touch_up(btn, tid)
    if not btn or not VIM then return false end
    local cx, cy = btn_center(btn)
    local ok = pcall(function() VIM:SendTouchEvent(tid, 2, cx, cy) end)
    if not ok then pcall(function() VIM:SendTouchEvent(tid, Enum.UserInputState.End, Vector2.new(cx, cy)) end) end
    return true
end

local function mob_tap(btn, tid)
    if not mob_touch_down(btn, tid) then return false end
    task.defer(function() mob_touch_up(btn, tid) end)
    return true
end

------------ block / dodge / unsheathe (v7322 guard core, v5.76 unsheathe gating) ------------
-- Rebuilt from the v7322 live dump (WeaponController / InputController /
-- DefenseRules / CombatConfig / LagRules):
--   * A block press sends BlockRequest(true) and opens a 0.18s DEFLECT window.
--     A hit resolved inside that window = Deflect; a hit on the same held guard
--     after the window = regular Block (exhaustion cost, no HP loss).
--   * StopBlocking sends BlockRequest(false); the real release is deferred to
--     max(block press + 0.18, impact release edge). Pressing again while that
--     release is pending is RetainGuard: a fresh BlockRequest(true), guard never
--     drops. Dropping a guard outside that window starts WHIFF endlag (~0.4s
--     with CanBlock() false), so a held guard is never dropped early.
--   * DeflectSuccess clears the guard locally (DEFLECT_ENDLAG ~0.111s); after a
--     deflect the key can be released immediately at no cost.
--   * Every press is TAP-ONLY: the key is released ~60ms after pressing; the
--     pending-release window keeps the guard open for the full 0.18s window.
--   * PC uses VIM right mouse (real input, never InputDispatcher.Touch on PC:
--     Touch can leave HeldActions stuck). Mobile uses InputDispatcher.Touch.
--     Each press uses exactly one path; failing paths rotate after 2 misses.

local block_release_at, _repress_at, _repress_hold, G, force_release_block, guard_demand, guard_request_now, guard_future_pending, press_unsheathe, guard_tick, press_dodge
do
block_release_at = 0  -- tick() of last hard guard release (used by smart counter)
_repress_at = 0
_repress_hold = 0

local RStorage = game:GetService("ReplicatedStorage")
local WC = nil
local IDISP = nil
do
    pcall(function()
        local ps = LP:FindFirstChild("PlayerScripts")
        if not ps then return end
        local ctrl = ps:FindFirstChild("Controllers")
        local wc_inst = ctrl and ctrl:FindFirstChild("WeaponController")
        if wc_inst then WC = require(wc_inst) end
        local utils = ps:FindFirstChild("Utils")
        local id_inst = utils and utils:FindFirstChild("InputDispatcher")
        if id_inst then IDISP = require(id_inst) end
    end)
end

G = {
    down = false, down_at = 0, up_at = 0,
    blocking = false, was_blocking = false, raised_at = 0,
    deflect_at = 0, deflect_block_ready = 0,
    hold_until = 0,
    last_contact_at = 0, last_combat_at = 0, last_guard_caught_at = 0,
    press_count = 0, last_press_reason = "", last_release_reason = "",
    demands = {},
    rejected_until = 0,
    hit_until = 0,
    wc_bad_until = 0,
    press_unconfirmed_since = 0,
    press_fail_streak = 0, fail_path = nil, fail_path_streak = 0,
    input_fail_at = 0, input_ok_at = 0,
    path = nil, path_used = nil, path_good = nil, path_start = 1,
    path_lead_extra = 0,
    touch_btn = nil,
    ic = nil, ic_owned = false,
    tap_release_at = 0, tap_key = nil,
    reblock_release_at = 0, reblock_press_at = 0,
    session_edge = 0,
    frame_lead = 0.008, tick_dt = 0.016, tick_last = 0,
    feint_hold_grace = 0.30, feint_hold_flag = false, feint_hold_at = -10,
    unsheathe_try = 0,
    cover_abort_at = 0,
}

-- PC: real right-mouse first; mobile: native InputDispatcher touch first.
G.path_order = if _isMobile then { "disp", "mob", "ic", "vim" } else { "vim", "evt", "ic", "disp" }

-- guard proof independent of the (possibly isolated) WeaponController copy:
-- the Block animation track only plays when the real local controller started a guard
local BLOCK_ANIM_IDS = {
    ["rbxassetid://87085232234816"] = true,  -- Katana Block
    ["rbxassetid://78914373953800"] = true,  -- Naginata Block
    ["rbxassetid://88853390774918"] = true,  -- Pistol Block
}
local function block_anim_playing()
    local ch = LP.Character
    if not ch then return false end
    local h = ch:FindFirstChildOfClass("Humanoid")
    local a = h and h:FindFirstChildOfClass("Animator")
    if not a then return false end
    local ok, trs = pcall(a.GetPlayingAnimationTracks, a)
    if not ok or type(trs) ~= "table" then return false end
    for _, tr in ipairs(trs) do
        local id = tr.Animation and tr.Animation.AnimationId
        if id and BLOCK_ANIM_IDS[id] and tr.IsPlaying ~= false and (tr.Speed or 1) > 0.01 then
            return true
        end
    end
    return false
end

local function guard_poll()
    local blocking = false
    if WC then
        local ok, v = pcall(function() return WC.IsBlocking() end)
        if ok and v == true then blocking = true end
    end
    if not blocking and block_anim_playing() then blocking = true end
    G.blocking = blocking
    return blocking
end

local function weapon_drawn()
    local ch = LP.Character
    if ch then
        local ok, v = pcall(function() return ch:GetAttribute("WeaponDrawn") end)
        if ok and v ~= nil then
            if v == true then
                G.unsheathe_try = 0
                if WC then
                    local okw, wv = pcall(function() return WC.IsWeaponDrawn() end)
                    if okw and wv == false then G.wc_bad_until = tick() + 6 end
                end
                return true
            end
            if WC then
                local okw, wv = pcall(function() return WC.IsWeaponDrawn() end)
                if okw and wv == true then return true end
            end
            return false
        end
    end
    if WC then
        local ok, v = pcall(function() return WC.IsWeaponDrawn() end)
        if ok and (v == true or v == false) then return v end
    end
    return true
end

local function own_attack_playing()
    local ch = LP.Character
    if not ch then return false end
    local hm = ch:FindFirstChildOfClass("Humanoid")
    local an = hm and hm:FindFirstChildOfClass("Animator")
    if not an then return false end
    local ok, trs = pcall(an.GetPlayingAnimationTracks, an)
    if not ok or type(trs) ~= "table" then return false end
    for _, tr in ipairs(trs) do
        local id = tr.Animation and tr.Animation.AnimationId
        if id and ATTACKS[id] and (tr.Speed or 1) > 0.01 then return true end
    end
    return false
end

local function guard_can_block()
    if not S.is_active() then return false end
    local nowg = tick()
    if (G.hit_until or 0) > nowg then return false end
    if own_attack_playing() then return false end
    if (G.wc_bad_until or 0) > nowg then return true end
    if not WC then return true end
    local ok, v = pcall(function() return WC.CanBlock() end)
    return (not ok) or v == true
end

local function guard_unblock_native()
    if IDISP then pcall(function() IDISP.SetNativeActive(false, "window") end) end
end

local function path_press(p)
    if p == "vim" then
        if not VIM then return false end
        local ok = pcall(function()
            VIM:SendMouseButtonEvent(0, 0, 1, false, game, 0)
            VIM:SendMouseButtonEvent(0, 0, 1, true, game, 0)
        end)
        return ok
    elseif p == "evt" then
        if not mouse2press then return false end
        local ok = pcall(mouse2press)
        return ok
    elseif p == "ic" then
        if not G.ic then
            pcall(function()
                local ps = LP:FindFirstChild("PlayerScripts")
                local ctrl = ps and ps:FindFirstChild("Controllers")
                local inst = ctrl and ctrl:FindFirstChild("InputController")
                if inst then
                    local m = require(inst)
                    if type(m) == "table" and type(m.SetBlockHeld) == "function" then G.ic = m end
                end
            end)
        end
        if not G.ic then return false end
        local ok = pcall(function() G.ic.SetBlockHeld(true, "Shared") end)
        if not ok then return false end
        if type(G.ic.IsBlockHeld) == "function" then
            local hok, hv = pcall(function() return G.ic.IsBlockHeld() end)
            if hok and hv == false then return false end
        end
        return true
    elseif p == "disp" then
        local d = _inputDispatcher or IDISP
        if not d then return false end
        local ok, res = pcall(function() return d.Touch("Block", true) end)
        if ok and res then return true end
        if ok then pcall(function() d.Touch("Block", false) end) end
        return false
    elseif p == "mob" then
        if _isMobile and _mob and _mob.block and mob_touch_down then
            pcall(function() mob_touch_down(_mob.block, T_BLOCK) end)
            return true
        end
        return false
    end
    return false
end

local function path_release(p)
    if p == "vim" then
        if VIM then pcall(function() VIM:SendMouseButtonEvent(0, 0, 1, false, game, 0) end) end
    elseif p == "evt" then
        if mouse2release then pcall(mouse2release) end
    elseif p == "ic" then
        if G.ic then pcall(function() G.ic.SetBlockHeld(false) end) end
    elseif p == "disp" then
        local d = _inputDispatcher or IDISP
        if d then pcall(function() d.Touch("Block", false) end) end
    elseif p == "mob" then
        if G.touch_btn and mob_touch_up then pcall(function() mob_touch_up(G.touch_btn, T_BLOCK) end) end
    end
end

local function ic_failsafe_clear()
    if not G.ic then return end
    pcall(function()
        if type(G.ic.IsBlockHeld) == "function" and G.ic.IsBlockHeld() == true then
            if type(G.ic.SetBlockHeld) == "function" then G.ic.SetBlockHeld(false) end
            if type(G.ic.IsBlockHeld) == "function" and G.ic.IsBlockHeld() == true
                and type(G.ic.HandleBlockEnd) == "function" then
                G.ic.HandleBlockEnd()
            end
        end
    end)
end

local function _raw_release(reason)
    if not G.down and not G.ic_owned then return end
    local path = G.path
    path_release(path)
    -- failsafe: a dropped VIM/mouse-up or executor quirk must never leave the real
    -- InputController held flag stuck (that would be a permanent held guard)
    ic_failsafe_clear()
    G.ic_owned = false
    G.path = nil
    G.touch_btn = nil
    G.down = false
    G.tap_release_at = 0
    G.up_at = tick()
    G.last_release_reason = reason or ""
end

local function press_block(reason)
    if not C.parry_on or S.pvp_safe or not S.is_active() then return false end
    if G.down then return false end
    if (G.hit_until or 0) > tick() then return false end
    local was_blocking = false
    if WC then pcall(function() was_blocking = WC.IsBlocking() == true end) end
    if not was_blocking and block_anim_playing() then was_blocking = true end
    guard_unblock_native()
    G.path = nil
    G.ic_owned = false
    local order = G.path_order
    local start = G.path_start or 1
    local n = #order
    for off = 0, n - 1 do
        local p = order[((start - 1 + off) % n) + 1]
        if path_press(p) then
            G.path = p
            G.ic_owned = (p == "ic")
            if p == "mob" then G.touch_btn = _mob and _mob.block end
            break
        end
    end
    if G.path == nil then
        G.input_fail_at = tick()
        G.press_fail_streak = (G.press_fail_streak or 0) + 1
        return false
    end
    local now = tick()
    G.path_used = G.path
    G.down = true
    G.down_at = now
    G.tap_release_at = now + 0.06
    if not was_blocking then
        G.session_edge = now + DEFLECT_WINDOW - 0.002
    end
    G.press_unconfirmed_since = now
    G.last_press_reason = reason or ""
    G.press_count = G.press_count + 1
    block_release_at = 0
    return true
end

function force_release_block()
    G.reblock_release_at = 0
    G.reblock_press_at = 0
    G.hold_until = 0
    G.tap_release_at = 0
    G.last_contact_at = 0
    G.session_edge = 0
    G.press_unconfirmed_since = 0
    G.tap_key = nil
    G.cover_abort_at = 0
    for k in pairs(G.demands) do G.demands[k] = nil end
    local was = G.down and G.blocking
    _raw_release("force")
    if was then block_release_at = tick() end
end

local function heartbeat_block_tick(_now) end

-- register a hit-window demand: press_at = when a fresh raise should happen,
-- win_start/win_end = predicted contact window of the phase (tick() domain)
function guard_demand(key, press_at, win_start, win_end, label, opts)
    if not C.parry_on or S.pvp_safe or not S.is_active() then return nil end
    opts = opts or {}
    if opts.existing then opts = opts.existing end
    local function merge(d)
        d.char = opts.char or d.char
        d.peak_dot = opts.peak_dot or d.peak_dot
        d.attack_key = opts.attack_key or d.attack_key
        d.weapon = opts.weapon or d.weapon
        if opts.block_only then d.block_only = true end
        if opts.force_fresh then d.force_fresh = true end
        if opts.npc then d.npc = true; d.zombie = (opts.zombie == true) end
        if opts.anim_id then d.anim_id = opts.anim_id end
    end
    local d = G.demands[key]
    if d then
        d.win_end = math.max(d.win_end, win_end)
        if win_start < d.win_start then d.win_start = win_start end
        if press_at < d.press_at then d.press_at = press_at end
        merge(d)
        G.hold_until = math.max(G.hold_until, d.win_end + GUARD_TAIL)
        return d
    end
    d = { key = key, press_at = press_at, win_start = win_start, win_end = win_end,
          label = label or key, covered = false, pressed_at = 0 }
    merge(d)
    G.demands[key] = d
    G.hold_until = math.max(G.hold_until, win_end + GUARD_TAIL)
    return d
end

local function guard_abort_attack(attack_key, now, why)
    if not attack_key then return end
    for k, d in pairs(G.demands) do
        if d.attack_key == attack_key then G.demands[k] = nil end
    end
end

local _guard_now_seq = 0
function guard_request_now(win_end, label)
    if not C.parry_on or S.pvp_safe or not S.is_active() then return nil end
    _guard_now_seq = _guard_now_seq + 1
    local now = tick()
    return guard_demand(tostring(label) .. "|" .. tostring(_guard_now_seq), now, now,
        math.max(win_end, now + 0.12), label)
end

function guard_future_pending(now)
    now = now or tick()
    for _, d in pairs(G.demands) do
        if d.win_end >= now + 0.05 and d.win_start > now + 0.03 then return true, d end
    end
    return false
end

-- server feedback keeps the guard engine in sync with the authoritative outcome
do
    local cr = RStorage:FindFirstChild("CombatRemotes")
    if cr then
        local function is_ours(defender)
            local my = LP.Character
            return defender == nil or defender == my
        end
        local function recent_press_for(now, attacker_name, max_age)
            local lim = max_age or 0.55
            for _, d in pairs(G.demands) do
                if d.pressed_at and d.pressed_at > 0 and (now - d.pressed_at) <= lim
                    and (not d.char or not attacker_name or d.char.Name == attacker_name) then
                    return true
                end
            end
            return false
        end
        local function consume_demands(now, attacker_name, allow_window)
            for _, d in pairs(G.demands) do
                if d.win_start <= now + allow_window and d.win_end >= now - 0.35
                    and (not d.char or not attacker_name or d.char.Name == attacker_name) then
                    d.contact = true
                    d.covered = true
                    d.consumed_at = now
                end
            end
        end
        local function release_after_deflect()
            if G.down then _raw_release("deflect") end
            ic_failsafe_clear()
            G.ic_owned = false
            G.reblock_release_at = 0
            G.reblock_press_at = 0
            G.session_edge = 0
            G.press_unconfirmed_since = 0
            G.tap_key = nil
            G.tap_release_at = 0
        end

        local ds = cr:FindFirstChild("DeflectSuccess")
        if ds then
            S.conns.guard_deflect = ds.OnClientEvent:Connect(function(attacker_name, defender, endlag)
                if not is_ours(defender) then return end
                local now = tick()
                local sn = workspace:GetServerTimeNow()
                G.deflect_at = now
                G.deflect_block_ready = now + DEFLECT_ENDLAG_FALLBACK
                if type(endlag) == "table" and type(endlag.block) == "number" then
                    G.deflect_block_ready = now + math.max(0, endlag.block - sn)
                end
                block_release_at = 0
                G.last_combat_at = now
                G.last_contact_at = now
                -- which phase was deflected (smart counter uses this to skip phase 2)
                local def_phase = 1
                for _, d in pairs(G.demands) do
                    if d.win_end >= now - 0.02 and d.force_fresh
                        and d.win_start <= now + 0.15
                        and (not d.char or not attacker_name or d.char.Name == attacker_name) then
                        def_phase = 2
                    end
                end
                S._last_deflect_phase = def_phase
                S._last_deflect_phase_at = now
                -- the deflect consumed the current window; only windows still ahead stay pending
                consume_demands(now, attacker_name, 0.15)
                -- successful deflect relaxes accumulated bias slowly toward neutral
                if S.lead_bias and S.lead_bias ~= 0 then S.lead_bias = S.lead_bias * 0.95 end
                release_after_deflect()
            end)
        end

        local bi = cr:FindFirstChild("BlockImpact")
        if bi then
            S.conns.guard_blockimpact = bi.OnClientEvent:Connect(function(attacker_name, defender, endlag, counter, hitinfo)
                if not is_ours(defender) then return end
                local now = tick()
                local sn = workspace:GetServerTimeNow()
                -- regular block instead of deflect = the press was early (window expired)
                if recent_press_for(now, attacker_name) then
                    S.lead_bias = math.clamp((S.lead_bias or 0) - 0.02, -0.10, 0.10)
                end
                if type(endlag) == "table" then
                    if type(endlag.block) == "number" then
                        G.deflect_block_ready = now + math.max(0, endlag.block - sn)
                    end
                    if type(endlag.release) == "number" then
                        G.bi_release = now + math.max(0, endlag.release - sn)
                    end
                end
                G.last_combat_at = now
                G.last_contact_at = now
                consume_demands(now, attacker_name, 0.15)
                G.hold_until = now + 0.025
            end)
        end

        local rej = cr:FindFirstChild("DefenseRejected")
        if rej then
            S.conns.guard_reject = rej.OnClientEvent:Connect(function(action, counter, ch, reason, retry_at)
                if ch ~= LP.Character or action ~= "block" then return end
                local now = tick()
                if type(retry_at) == "number" then
                    G.rejected_until = now + math.max(0, retry_at - workspace:GetServerTimeNow())
                else
                    G.rejected_until = now + 0.15
                end
                -- rejected press never opened a guard: let the demand retry
                for _, d in pairs(G.demands) do
                    if d.covered and d.pressed_at and d.pressed_at > now - 0.25 and not d.contact then
                        d.covered = false
                        d.pressed_at = 0
                        if d.press_at < now + 0.04 then d.press_at = now + 0.04 end
                    end
                end
            end)
        end

        local sb = cr:FindFirstChild("SecboxHitReceived")
        if sb then
            S.conns.guard_secbox = sb.OnClientEvent:Connect(function(attacker_name, amount, a3, a4, a5, effect)
                local now = tick()
                G.last_combat_at = now
                G.last_contact_at = now
                -- CombatClient: kind ~= "exhaustion" is a deflected shaft hit, otherwise a
                -- regular blocked shaft hit (Naginata phase 1)
                local shaft_deflect = (effect ~= "exhaustion")
                for _, d in pairs(G.demands) do
                    if d.win_start <= now + 0.15 and d.win_end >= now - 0.35
                        and (not d.char or not attacker_name or d.char.Name == attacker_name) then
                        d.covered = true
                        d.contact = true
                        d.consumed_at = now
                    elseif d.win_end >= now - 0.02 and d.win_start > now + 0.15 then
                        d.covered = false   -- blade phase gets its own fresh tap
                    end
                end
                if shaft_deflect then
                    G.deflect_at = now
                    G.deflect_block_ready = now + DEFLECT_ENDLAG_FALLBACK
                    S._last_deflect_phase = 1
                    S._last_deflect_phase_at = now
                    if S.lead_bias and S.lead_bias ~= 0 then S.lead_bias = S.lead_bias * 0.95 end
                    release_after_deflect()
                else
                    if recent_press_for(now, attacker_name) then
                        S.lead_bias = math.clamp((S.lead_bias or 0) - 0.02, -0.10, 0.10)
                    end
                    if G.down then _raw_release("secbox_block") end
                    G.hold_until = now + 0.025
                end
            end)
        end

        local gc = cr:FindFirstChild("GuardCaught")
        if gc then
            S.conns.guard_caught = gc.OnClientEvent:Connect(function(ch, counter)
                if ch == LP.Character then
                    local now = tick()
                    G.last_guard_caught_at = now
                    G.last_combat_at = now
                    G.last_contact_at = now
                    if now + 0.035 > G.hold_until then G.hold_until = now + 0.035 end
                end
            end)
        end

        local ph = cr:FindFirstChild("PlayerHit")
        if ph then
            S.conns.guard_playerhit = ph.OnClientEvent:Connect(function(attacker_name, kind, info)
                local my = LP.Character
                local victim = type(info) == "table" and info.victim or nil
                if victim ~= nil and victim ~= my then return end
                local now = tick()
                G.hit_until = now + 0.10
                G.last_combat_at = now
                G.last_contact_at = now
                -- hit right after a press = press was too late; learn a positive lead bias.
                -- (older presses are whiff-lock / feint-bait follow-ups, not timing evidence)
                if recent_press_for(now, attacker_name, 0.22) then
                    S.lead_bias = math.clamp((S.lead_bias or 0) + 0.02, -0.10, 0.10)
                end
                if G.down then _raw_release("hit") end
                for k, d in pairs(G.demands) do
                    if not d.contact and d.win_start <= now + 0.05 then G.demands[k] = nil end
                end
            end)
        end

        local brr = cr:FindFirstChild("BlockReleaseResolved")
        if brr then
            S.conns.guard_release_resolved = brr.OnClientEvent:Connect(function(ch, counter, entries, flag)
                if ch == LP.Character then
                    local now = tick()
                    if type(entries) == "table" and type(entries.WHIFF_ENDLAG) == "table" then
                        -- release was resolved without a clean catch
                        G.last_combat_at = now
                    end
                end
            end)
        end
    end
end

local _last_unsheathe = 0
function press_unsheathe(force)
    -- Auto Unsheathe OFF never draws. ON draws only from guard_tick, right before
    -- a scheduled block press for a real incoming hit (reactive parry draw).
    if not C.auto_unsheathe or not S.is_active() then return false end
    local now = tick()
    if now - _last_unsheathe < 0.30 then return false end
    _last_unsheathe = now
    G.unsheathe_try = (G.unsheathe_try or 0) + 1
    local ord = _isMobile and { "disp", "mob", "vim", "key" } or { "vim", "disp", "key" }
    local meth = ord[((G.unsheathe_try - 1) % #ord) + 1]
    if meth == "disp" and _inputDispatcher then
        local tok, tres = pcall(function() return _inputDispatcher.Touch("Equip", true) end)
        task.delay(0.08, function() pcall(function() _inputDispatcher.Touch("Equip", false) end) end)
        if tok and tres then return true end
    elseif meth == "mob" and _isMobile and _mob and _mob.equip and mob_tap then
        pcall(function() mob_tap(_mob.equip, T_EQUIP) end)
        return true
    elseif meth == "vim" and VIM then
        pcall(function()
            VIM:SendKeyEvent(true, Enum.KeyCode.One, false, game)
            task.delay(0.08, function() pcall(function() VIM:SendKeyEvent(false, Enum.KeyCode.One, false, game) end) end)
        end)
        return true
    elseif meth == "key" and keypress then
        pcall(function()
            keypress(0x31)
            task.delay(0.08, function() pcall(function() keyrelease(0x31) end) end)
        end)
        return true
    end
    if meth ~= "vim" and VIM then
        pcall(function()
            VIM:SendKeyEvent(true, Enum.KeyCode.One, false, game)
            task.delay(0.08, function() pcall(function() VIM:SendKeyEvent(false, Enum.KeyCode.One, false, game) end) end)
        end)
        return true
    elseif meth ~= "disp" and _inputDispatcher then
        local tok, tres = pcall(function() return _inputDispatcher.Touch("Equip", true) end)
        task.delay(0.08, function() pcall(function() _inputDispatcher.Touch("Equip", false) end) end)
        if tok and tres then return true end
    end
    if _isMobile and _mob and _mob.equip and mob_tap then
        pcall(function() mob_tap(_mob.equip, T_EQUIP) end)
        return true
    end
    if keypress then
        pcall(function()
            keypress(0x31)
            task.delay(0.08, function() pcall(function() keyrelease(0x31) end) end)
        end)
        return true
    end
    return false
end

function guard_tick(now)
    if not C.parry_on or S.pvp_safe or not S.is_active() then
        if G.down then _raw_release(S.pvp_safe and "pvp_safe" or "parry_off") end
        G.hold_until = 0
        for k in pairs(G.demands) do G.demands[k] = nil end
        G.reblock_release_at = 0
        G.reblock_press_at = 0
        G.session_edge = 0
        G.tap_key = nil
        G.press_unconfirmed_since = 0
        G.cover_abort_at = 0
        return
    end

    -- frame interval estimate: half-frame lookahead compensates quantization
    if now > (G.tick_last or 0) + 0.001 then
        local dtf = now - (G.tick_last or now)
        if dtf > 0 and dtf < 0.12 then
            G.tick_dt = dtf
            G.frame_lead = math.min(0.030, dtf * 0.5)
        end
        G.tick_last = now
    end

    -- TAP-ONLY pulse release: key up ~60ms after press; StopBlocking defers the
    -- real release to the 0.18s window edge, so the deflect window completes
    if G.down and (G.tap_release_at or 0) > 0 and now >= G.tap_release_at then
        G.tap_release_at = 0
        _raw_release("tap")
    end

    -- NPC/zombie toggle-off prunes their queued demands immediately
    local _npc_pruned = false
    for k, d in pairs(G.demands) do
        if d.npc and ((d.zombie and not C.zombie_parry) or ((not d.zombie) and not C.npc_parry)) then
            G.demands[k] = nil
            _npc_pruned = true
        end
    end
    if _npc_pruned and next(G.demands) == nil and not G.down and not G.blocking then G.hold_until = 0 end

    -- dead / despawned attackers: drop demands, cut dead holds
    local _dead_pruned = false
    for k, d in pairs(G.demands) do
        local ch = d.char
        if ch then
            if not ch.Parent then
                G.demands[k] = nil
                _dead_pruned = true
            else
                local okh, hum = pcall(function() return ch:FindFirstChildOfClass("Humanoid") end)
                if okh and hum and (tonumber(hum.Health) or 1) <= 0 then
                    G.demands[k] = nil
                    _dead_pruned = true
                end
            end
        end
    end
    if _dead_pruned then
        local any_live = false
        for _, d in pairs(G.demands) do
            if not d.contact and d.win_end >= now - 0.02 then any_live = true; break end
        end
        if not any_live and (G.down or G.blocking) and G.hold_until > now + 0.02 then
            G.hold_until = now + 0.02
        end
    end

    -- cancelled/feinted attack animations: future phases prune immediately, current
    -- phases after 3 missing samples so a cancelled swing cannot pin the guard
    local _anim_pruned = false
    for k, d in pairs(G.demands) do
        if d.char and d.anim_id and not d.contact then
            local keep = false
            if d.char.Parent then
                local a = get_anim and get_anim(d.char)
                if a then
                    local ok, trs = pcall(a.GetPlayingAnimationTracks, a)
                    if ok and type(trs) == "table" then
                        for _, tr in ipairs(trs) do
                            if tr.Animation and tr.Animation.AnimationId == d.anim_id
                                and (tr.Speed or 1) > 0.05 then
                                keep = true
                                break
                            end
                        end
                    end
                end
            end
            if keep then
                d.anim_miss = 0
            elseif d.win_start > now + 0.03 then
                G.demands[k] = nil
                _anim_pruned = true
            else
                d.anim_miss = (d.anim_miss or 0) + 1
                if d.anim_miss >= 3 then
                    G.demands[k] = nil
                    _anim_pruned = true
                end
            end
        end
    end
    if _anim_pruned then
        local any_live = false
        for _, d in pairs(G.demands) do
            if not d.contact and d.win_end >= now - 0.02 then any_live = true; break end
        end
        if not any_live then
            if G.down or G.blocking then
                if G.hold_until > now + 0.02 then G.hold_until = now + 0.02 end
            else
                G.hold_until = 0
            end
        end
    end

    local blocking = guard_poll()
    if blocking and not G.was_blocking then
        G.raised_at = now
        if G.path_used then
            G.path_good = G.path_used
            for idx, p in ipairs(G.path_order) do
                if p == G.path_used then G.path_start = idx; break end
            end
            -- native paths raise synchronously; VIM/mouse/touch events land ~1 frame later
            G.path_lead_extra = (G.path_used == "ic" or G.path_used == "disp") and 0 or 0.018
        end
        G.input_ok_at = now
        G.input_fail_at = 0
        G.press_fail_streak = 0
        G.fail_path = nil
        G.fail_path_streak = 0
        G.wc_bad_until = 0
    elseif not blocking and G.was_blocking then
        G.raised_at = 0
        for _, d in pairs(G.demands) do
            if d.win_end >= now - 0.02 and not d.contact then d.covered = false end
        end
        if G.down then G.press_unconfirmed_since = now end
    end
    G.was_blocking = blocking
    if blocking then G.press_unconfirmed_since = 0 end

    -- synthetic press that never produced a guard (isolated module copy / refused
    -- key event): retract optimistic coverage, release and rotate input path
    local _unconf_wait = 0.05
    if G.path_used and G.path_used == G.path_good then _unconf_wait = 0.085 end
    if G.down and not blocking and G.press_unconfirmed_since > 0
        and (now - G.press_unconfirmed_since) >= _unconf_wait then
        local since = G.press_unconfirmed_since
        for _, d in pairs(G.demands) do
            if d.covered and not d.contact and d.pressed_at and d.pressed_at >= since - 0.03 then
                d.covered = false
                d.pressed_at = 0
                if d.press_at < now + 0.025 then d.press_at = now + 0.025 end
            end
        end
        local failed = G.path_used or G.path
        if failed then
            if G.fail_path == failed then
                G.fail_path_streak = (G.fail_path_streak or 0) + 1
            else
                G.fail_path = failed
                G.fail_path_streak = 1
            end
            local rot_limit = (failed == G.path_good and G.path_good ~= nil) and 4 or 2
            if G.fail_path_streak >= rot_limit then
                for idx, p in ipairs(G.path_order) do
                    if p == failed then G.path_start = (idx % #G.path_order) + 1; break end
                end
                if failed == G.path_good then G.path_good = nil; G.path_lead_extra = 0 end
                G.fail_path = nil
                G.fail_path_streak = 0
            end
        end
        G.press_fail_streak = (G.press_fail_streak or 0) + 1
        if G.press_fail_streak >= 4 then G.input_fail_at = now end
        G.reblock_release_at = 0
        G.reblock_press_at = 0
        G.tap_key = nil
        G.session_edge = 0
        _raw_release("press_unconfirmed")
    end

    -- classify live demands
    local next_due = nil       -- direct press: guard down, or guard up but key already up
    local tap_due = nil        -- guard up AND key down: needs release->RetainGuard press
    local max_win_end = 0
    local has_active = false
    for k, d in pairs(G.demands) do
        if now > d.win_end + GUARD_TAIL + 0.15 then
            G.demands[k] = nil
        elseif d.win_end >= now - 0.02 then
            has_active = true
            if not d.contact and d.win_end > max_win_end then max_win_end = d.win_end end
            if not d.covered then
                local fresh_cover = false
                if blocking and G.down_at > 0 and not d.force_fresh then
                    if d.block_only then
                        fresh_cover = true
                    else
                        local eff_start = G.down_at + (S._ping_s or 0)
                        fresh_cover = (d.win_start >= eff_start - 0.015)
                            and (d.win_start <= eff_start + DEFLECT_WINDOW - 0.006)
                    end
                end
                if fresh_cover then
                    d.covered = true
                    d.pressed_at = G.down_at
                elseif blocking and G.down then
                    if now >= d.press_at and (not tap_due or d.press_at < tap_due.press_at) then
                        tap_due = d
                    end
                else
                    if not next_due or d.press_at < next_due.press_at then next_due = d end
                end
            end
        end
    end
    if has_active and (max_win_end + GUARD_TAIL) > G.hold_until then
        G.hold_until = max_win_end + GUARD_TAIL
    end

    -- guard is up and key is still down, but the next phase needs a fresh deflect
    -- window: release->press inside the pending window = RetainGuard (no guard drop).
    -- If the pending window already closed, releasing would trigger WHIFF endlag, so
    -- keep the held guard as a regular block instead.
    if tap_due and blocking and G.down and now >= tap_due.press_at and now >= G.rejected_until
        and G.reblock_release_at == 0 and G.reblock_press_at == 0 then
        local retain_ok = G.session_edge > 0
            and (now + REBLOCK_GAP + 0.014 <= G.session_edge)
        if retain_ok then
            G.reblock_release_at = now
            G.tap_key = tap_due.key
        else
            tap_due.covered = true
            tap_due.block_only = true
            tap_due.pressed_at = now
        end
    end

    -- release step of a tap/reblock: release then press after REBLOCK_GAP
    if G.reblock_release_at > 0 and now >= G.reblock_release_at then
        G.reblock_release_at = 0
        if G.down and blocking then
            if G.session_edge > 0 and (now + REBLOCK_GAP + 0.002 <= G.session_edge) then
                _raw_release(G.tap_key and "tap" or "reblock")
                G.reblock_press_at = now + REBLOCK_GAP
            else
                if G.tap_key then
                    local td = G.demands[G.tap_key]
                    if td and not td.contact then
                        td.covered = true
                        td.block_only = true
                        td.pressed_at = now
                    end
                end
                G.tap_key = nil
            end
        elseif not blocking and (next_due or tap_due or (G.bi_release or 0) > now) then
            G.reblock_press_at = now + REBLOCK_GAP
        end
    end

    -- press step after release: RetainGuard if still blocking, fresh StartBlocking otherwise
    if G.reblock_press_at > 0 and now >= G.reblock_press_at then
        G.reblock_press_at = 0
        local any_live = false
        for _, d in pairs(G.demands) do
            if d.win_end >= now - 0.02 then any_live = true; break end
        end
        if not any_live then
            G.tap_key = nil
        elseif weapon_drawn() then
            local still_blocking = guard_poll()
            if still_blocking or guard_can_block() then
                local tk = G.tap_key
                local pressed = press_block(tk and "tap_refresh" or "reblock")
                if pressed then
                    for _, d in pairs(G.demands) do
                        if d.win_end >= now - 0.02 then
                            if not d.covered then
                                if d.press_at <= now + 0.045 and ((not d.force_fresh) or tk == d.key) then
                                    d.covered = true
                                    d.pressed_at = now
                                end
                            elseif ((not d.force_fresh) or tk == d.key)
                                and d.win_start <= now + DEFLECT_WINDOW - 0.01 then
                                d.pressed_at = now
                            end
                        end
                    end
                    G.tap_key = nil
                else
                    G.reblock_press_at = now + 0.03
                end
            else
                G.reblock_press_at = now + 0.03
            end
        else
            press_unsheathe()
            G.reblock_press_at = now + 0.05
        end
    end

    -- reactive draw: Auto Unsheathe ON only, and only when a block press is due
    -- because of a predicted real hit. Drawing ~50ms ahead lets the block press
    -- land on its scheduled time; sheathed + toggle OFF never draws.
    if C.auto_unsheathe and next_due and not G.down and G.reblock_release_at == 0
        and G.reblock_press_at == 0 and now >= G.rejected_until
        and (now + (G.frame_lead or 0) + 0.055) >= next_due.press_at then
        if not weapon_drawn() then
            if press_unsheathe() then G.reblock_press_at = now + 0.05 end
        end
    end

    -- direct raise: guard down, or guard still up but the key is already released
    -- (pulse ended inside the 0.18s pending window -> press is a fresh RetainGuard)
    if next_due and not G.down and (now + (G.frame_lead or 0)) >= next_due.press_at
        and G.reblock_release_at == 0 and G.reblock_press_at == 0
        and now >= G.rejected_until then
        if weapon_drawn() and guard_can_block() then
            local pressed = press_block("demand:" .. tostring(next_due.label))
            if pressed then
                for _, d in pairs(G.demands) do
                    if not d.covered and d.win_end >= now - 0.02 and d.press_at <= now + 0.045
                        and ((not d.force_fresh) or d.key == next_due.key) then
                        d.covered = true
                        d.pressed_at = now
                    end
                end
            else
                for _, d in pairs(G.demands) do
                    if not d.covered and d.win_end >= now - 0.02 and d.press_at <= now + 0.03
                        and ((not d.force_fresh) or d.key == next_due.key) then
                        d.press_at = now + 0.035
                    end
                end
            end
        elseif not weapon_drawn() then
            if press_unsheathe() then G.reblock_press_at = now + 0.05 end
        end
    end

    -- idle cleanup: key down but game never started a guard, nothing pending
    if G.down and not blocking and not has_active and next_due == nil then
        if now - G.down_at > 0.12 and G.deflect_block_ready <= now then
            _raw_release("idle")
        end
    end

    -- release a held guard once its contact window is over; a nearby hostile never
    -- pins the guard forever (passive drain 4/s, bait swings would guard-break)
    if G.down and blocking and next_due == nil and tap_due == nil and now >= G.hold_until
        and G.reblock_release_at == 0 and G.reblock_press_at == 0 then
        local caught_recent = (now - (G.last_guard_caught_at or 0)) < 0.025
        local recent_contact = (now - (G.last_combat_at or 0)) < 0.025
        local pending_refresh = false
        for _, d in pairs(G.demands) do
            if d.win_end >= now - 0.02 and not d.covered and d.press_at <= now + 0.22 then
                pending_refresh = true
                break
            end
        end
        if not pending_refresh and not caught_recent and not recent_contact then
            _raw_release("window_closed")
            block_release_at = now
            G.hold_until = 0
        end
    end

    -- stale held key recovery (press never reached the game)
    if G.down and not blocking and (now - G.down_at) > 1.0 and not has_active then
        _raw_release("stale")
    end
end

-- watchdog: independent of the combat loop; a frame hitch or executor stall can
-- never leave the synthetic block key down past the tap pulse or the IC flag stuck
task.spawn(function()
    while S.is_active() do
        task.wait(0.02)
        if not S.is_active() then break end
        local now = tick()
        if G.down then
            local rel = G.tap_release_at or 0
            if (rel > 0 and now >= rel + 0.05)
                or (rel == 0 and G.down_at and (now - G.down_at) > 0.12) then
                _raw_release("watchdog")
                G.hold_until = 0
            end
        elseif G.ic_owned then
            ic_failsafe_clear()
            G.ic_owned = false
        elseif G.up_at and (now - G.up_at) <= 0.20 and G.ic then
            ic_failsafe_clear()
        end
    end
end)

function press_dodge()
    if not C.dodge_on or not S.is_active() then return end
    if _isMobile and _inputDispatcher then
        pcall(function()
            _inputDispatcher.Touch("Dodge", true)
            task.delay(0.08, function() pcall(function() _inputDispatcher.Touch("Dodge", false) end) end)
        end)
        return
    end
    if _isMobile and _mob and _mob.dodge and mob_tap then
        pcall(function() mob_tap(_mob.dodge, T_DODGE) end)
        return
    end
    if VIM then
        VIM:SendKeyEvent(true, Enum.KeyCode.C, false, game)
        task.delay(0.08, function() VIM:SendKeyEvent(false, Enum.KeyCode.C, false, game) end)
    elseif keypress then
        keypress(0x43); task.delay(0.08, function() keyrelease(0x43) end)
    end
end
end

------------ party / clan / whitelist (rewritten from scratch) ------------
-- All three checks are cached per character. During an active Pit fight every
-- other fighter is an opponent, so ally filters are bypassed (parry always defends;
-- counter skips only outside Pit through should_react below).
local party_cache = {}
local clan_cache = {}
local wl_cache = {}
local _my_clan = nil
local _my_clan_t = 0
local PARTY_CACHE_TTL = 2.0
local CLAN_CACHE_TTL = 5.0
local WL_CACHE_TTL = 3.0

local function _read_party_ids(data)
    local ids = {}
    if type(data) ~= "table" then return ids end
    local members = data.Members or data.members or data.PartyMembers or data.players
    if type(members) ~= "table" then members = data end
    for _, v in pairs(members) do
        local id = nil
        if type(v) == "number" then
            id = v
        elseif type(v) == "string" then
            id = tonumber(v)
        elseif type(v) == "table" then
            id = v.UserId or v.userId or v.UserID or v.Id or v.id or v.User or v.user
        end
        if type(id) == "number" then ids[id] = true end
    end
    if next(ids) == nil then
        local leader = data.LeaderUserId or data.leaderUserId or data.Leader
        if type(leader) == "number" then ids[leader] = true end
    end
    return ids
end

pcall(function()
    local cr = game:GetService("ReplicatedStorage"):FindFirstChild("CombatRemotes")
    if not cr then return end
    local party_updated = cr:FindFirstChild("PartyUpdated")
    local party_disbanded = cr:FindFirstChild("PartyDisbanded")
    local party_sync = cr:FindFirstChild("RequestPartySync")

    local function apply_snapshot(data)
        S.party_members = _read_party_ids(data)
        party_cache = {}
    end
    if party_updated and party_updated:IsA("RemoteEvent") then
        S.conns.party_updated = party_updated.OnClientEvent:Connect(apply_snapshot)
    end
    if party_disbanded and party_disbanded:IsA("RemoteEvent") then
        S.conns.party_disbanded = party_disbanded.OnClientEvent:Connect(function() apply_snapshot(nil) end)
    end
    if party_sync and party_sync:IsA("RemoteFunction") then
        local function pull()
            local ok, data = pcall(function() return party_sync:InvokeServer() end)
            if ok then apply_snapshot(data) end
        end
        task.spawn(pull)
        task.spawn(function()
            while S.running do
                task.wait(5.0)
                pull()
            end
        end)
    end
end)

local function is_party_member(char)
    if not C.skip_party then return false end
    if S.in_arena then return false end
    local now = tick()
    local cached = party_cache[char]
    if cached and (now - cached.t) < PARTY_CACHE_TTL then return cached.v end
    local p = Players:GetPlayerFromCharacter(char)
    if not p then
        party_cache[char] = { v = false, t = now }
        return false
    end
    local member = false
    if S.party_members and S.party_members[p.UserId] then member = true end
    if not member and LP.Team and p.Team and LP.Team == p.Team and LP.Team.Name ~= "Neutral" then
        member = true
    end
    party_cache[char] = { v = member, t = now }
    return member
end

local function _current_clan_id()
    local now = tick()
    if _my_clan ~= nil and (now - _my_clan_t) < CLAN_CACHE_TTL then return _my_clan end
    _my_clan_t = now
    local id = false
    pcall(function()
        local v = LP:GetAttribute("FactionId")
        if v ~= nil and v ~= "" then id = v end
    end)
    _my_clan = id
    return id
end

local function is_clan_member(char)
    if not C.skip_clan then return false end
    if S.in_arena then return false end
    local now = tick()
    local cached = clan_cache[char]
    if cached and (now - cached.t) < CLAN_CACHE_TTL then return cached.v end
    local mine = _current_clan_id()
    if not mine then
        clan_cache[char] = { v = false, t = now }
        return false
    end
    local p = Players:GetPlayerFromCharacter(char)
    if not p then
        clan_cache[char] = { v = false, t = now }
        return false
    end
    local same = false
    pcall(function()
        local theirs = p:GetAttribute("FactionId")
        if theirs ~= nil and theirs ~= "" and theirs == mine then same = true end
    end)
    clan_cache[char] = { v = same, t = now }
    return same
end

local function is_whitelisted(char)
    if not char or #C.whitelist == 0 then return false end
    if S.in_arena then return false end
    local now = tick()
    local cached = wl_cache[char]
    if cached and (now - cached.t) < WL_CACHE_TTL then return cached.v end
    local listed = false
    local p = Players:GetPlayerFromCharacter(char)
    if p then
        local dn = p.DisplayName
        for _, name in ipairs(C.whitelist) do
            if name == dn then listed = true; break end
        end
    end
    wl_cache[char] = { v = listed, t = now }
    return listed
end

-- should auto-counter / offense react to this character? Parry always defends;
-- ally filtering only applies to offensive reactions (Pit override handled inside).
local function should_react(char)
    if is_party_member(char) or is_clan_member(char) or is_whitelisted(char) then
        return false
    end
    return true
end

------------ shared caches (combat + esp) ------------
local players_cache = { list = {}, t = 0, map = {} }
local PLAYERS_CACHE_TTL = 0.5
local weapon_cache = {}  -- [char] = { name = "Katana", t = tick() }
local WEAPON_CACHE_TTL = 2.0

local function get_players_cached()
    local now = tick()
    if (now - players_cache.t) < PLAYERS_CACHE_TTL then
        return players_cache.list, players_cache.map
    end
    local list = Players:GetPlayers()
    local map = {}
    for _, p in ipairs(list) do
        if p.Character then map[p.Character] = true end
    end
    players_cache.list = list
    players_cache.map = map
    players_cache.t = now
    return list, map
end

------------ entity management ------------
-- Rewritten (v5.74): players + NPC models near us, sorted by distance. Party/clan/
-- whitelisted players stay in the list so ESP can mark them as allies and the Pit
-- can treat every other fighter as an opponent; combat decides reactions separately.
local function refresh_combat()
    local now = tick()
    if now - S.ent_stamp < 0.5 then return end
    S.ent_stamp = now

    local me = LP.Character
    local mr = me and hrp(me)
    if not mr then S.combat_ents = {}; return end
    local mp = mr.Position
    local max_dist = C.scan_range * 1.5
    local list = {}
    local plrs, player_chars = get_players_cached()
    local function add_char(ch, anim)
        if not anim then return end
        local r = hrp(ch)
        if r and mag(mp, r.Position) <= max_dist then
            list[#list + 1] = { char = ch, anim = anim, key = tostring(ch) }
        end
    end
    for _, p in ipairs(plrs) do
        local ch = p.Character
        if p ~= LP and ch then
            local ok = alive(ch)
            if ok then add_char(ch, get_anim(ch)) end
        end
    end

    local function scan_models(parent, depth)
        if depth > 3 then return end
        local ok, children = pcall(parent.GetChildren, parent)
        if not ok then return end
        for _, obj in ipairs(children) do
            if obj:IsA("Model") then
                local hum = obj:FindFirstChildOfClass("Humanoid")
                if hum then
                    if not player_chars[obj] and obj ~= me and (tonumber(hum.Health) or 0) > 0 then
                        add_char(obj, get_anim(obj))
                    end
                else
                    scan_models(obj, depth + 1)
                end
            elseif obj:IsA("Folder") then
                scan_models(obj, depth + 1)
            end
        end
    end
    scan_models(workspace, 0)

    for ch in pairs(weapon_cache) do
        if not ch.Parent then weapon_cache[ch] = nil end
    end
    for ch in pairs(party_cache) do
        if not ch.Parent then party_cache[ch] = nil end
    end
    for ch in pairs(clan_cache) do
        if not ch.Parent then clan_cache[ch] = nil end
    end

    table.sort(list, function(a, b)
        local ra, rb = hrp(a.char), hrp(b.char)
        if not ra then return false end
        if not rb then return true end
        return (mp - ra.Position).Magnitude < (mp - rb.Position).Magnitude
    end)
    S.combat_ents = list
end

-- fragment discovery: tagged fragments + Map.Functionals.Fragments + NearbyReveal keys
local is_alive, is_frag_visible
do
local FRAG_TAG = "RemnantScrapFragment"
function is_alive(inst)
    if not inst or not inst.Parent then return false end
    local ok, r = pcall(inst.IsDescendantOf, inst, workspace)
    return ok and r
end
local is_valid_frag = is_alive
local function frag_part(inst)
    if not inst then return nil end
    if inst:IsA("BasePart") then return inst end
    local ok, part = pcall(function() return inst:FindFirstChildWhichIsA("BasePart", true) end)
    if ok and part then return part end
    return nil
end
function is_frag_visible(inst)
    if not is_alive(inst) then return false end
    local part = frag_part(inst)
    return part ~= nil and (tonumber(part.Transparency) or 1) < 0.5
end
local function rescan_fragments()
    local ok, tagged = pcall(CS.GetTagged, CS, FRAG_TAG)
    if ok and type(tagged) == "table" then
        for _, f in ipairs(tagged) do
            if is_alive(f) and not S.fragments[f] then S.fragments[f] = true end
        end
    end
    pcall(function()
        local map = workspace:FindFirstChild("Map")
        local funcs = map and map:FindFirstChild("Functionals")
        local folder = funcs and funcs:FindFirstChild("Fragments")
        if folder then
            for _, f in ipairs(folder:GetChildren()) do
                if is_alive(f) and not S.fragments[f] then S.fragments[f] = true end
            end
        end
    end)
end
pcall(function()
    rescan_fragments()
    CS:GetInstanceAddedSignal(FRAG_TAG):Connect(function(i)
        if is_alive(i) then S.fragments[i] = true end
    end)
    CS:GetInstanceRemovedSignal(FRAG_TAG):Connect(function(i)
        S.fragments[i] = nil
    end)
    local map = workspace:FindFirstChild("Map")
    local funcs = map and map:FindFirstChild("Functionals")
    local folder = funcs and funcs:FindFirstChild("Fragments")
    if folder then
        folder.ChildAdded:Connect(function(f)
            if is_alive(f) then S.fragments[f] = true end
        end)
        folder.ChildRemoved:Connect(function(f)
            S.fragments[f] = nil
        end)
    end
end)
task.spawn(function()
    task.wait(4)
    while S.running do
        rescan_fragments()
        for inst in pairs(S.fragments) do
            if not is_alive(inst) then S.fragments[inst] = nil end
        end
        task.wait(8)
    end
end)

------------ auto-collect fragments (v5.74 rewrite) ------------
-- Collect uses the game's native Interact path (E / Touch "Interact"), which asks
-- the server with the real fragment Handle. A direct FragmentCollectRequest(handle)
-- is fired as a fallback only when the Handle can be resolved from the NearbyReveal
-- source keys (the v7322 remote expects a Handle string, not a position id).
local FRAG_RADIUS = 7
local FRAG_COLLECT_CD = 0.55
local FRAG_DIRECT_CD = 0.5
local _frag_last_press = 0
local _frag_direct_last = {}
local _frag_rejected_until = {}
local _frag_seen = {}
local _frag_collect_remote = nil
local _frag_sync_remote = nil

local function _press_interact()
    if not C.auto_collect or not S.is_active() then return end
    if _isMobile and _inputDispatcher then
        pcall(function() _inputDispatcher.Touch("Interact", true) end)
        task.delay(0.05, function() pcall(function() _inputDispatcher.Touch("Interact", false) end) end)
    elseif VIM then
        pcall(function() VIM:SendKeyEvent(true, Enum.KeyCode.E, false, game) end)
        task.delay(0.05, function() pcall(function() VIM:SendKeyEvent(false, Enum.KeyCode.E, false, game) end) end)
    elseif keypress then
        pcall(function() keypress(0x45) end)
        task.delay(0.05, function() pcall(function() keyrelease(0x45) end) end)
    end
end

local function _frag_handle_for(inst, pos)
    local h = nil
    pcall(function()
        if inst.GetAttribute then h = inst:GetAttribute("Handle") end
    end)
    if type(h) == "string" and #h > 0 then return h end
    -- revealed clones strip Handle; the source key in PlayerGui.NearbyReveal.Scrap
    -- keeps it and the clone preserves the same world position.
    local found = nil
    pcall(function()
        local pg = LP:FindFirstChild("PlayerGui")
        local nb = pg and pg:FindFirstChild("NearbyReveal")
        local scrap = nb and nb:FindFirstChild("Scrap")
        if not scrap or not pos then return end
        for _, key in ipairs(scrap:GetChildren()) do
            local kh = key:GetAttribute("Handle")
            if type(kh) == "string" and #kh > 0 then
                local kp = key:IsA("BasePart") and key.Position or nil
                if not kp then
                    local pp = key.PrimaryPart or (key.FindFirstChildWhichIsA and key:FindFirstChildWhichIsA("BasePart", true))
                    kp = pp and pp.Position
                end
                if kp and (kp - pos).Magnitude <= 4 then found = kh; break end
            end
        end
    end)
    return found
end

pcall(function()
    local rs = game:GetService("ReplicatedStorage")
    local cr = rs:FindFirstChild("CombatRemotes")
    if not cr then return end
    _frag_collect_remote = cr:FindFirstChild("FragmentCollectRequest")
    _frag_sync_remote = cr:FindFirstChild("RequestFragmentSync")
    local collected = cr:FindFirstChild("FragmentCollected")
    if collected then
        S.conns.frag_collected = collected.OnClientEvent:Connect(function(handle, total)
            if type(handle) == "string" then _frag_rejected_until[handle] = nil end
        end)
    end
    local rejected = cr:FindFirstChild("FragmentCollectRejected")
    if rejected then
        S.conns.frag_rejected = rejected.OnClientEvent:Connect(function(handle, reason)
            if handle ~= nil then
                _frag_rejected_until[tostring(handle)] = tick()
            end
        end)
    end
end)

if true then
    task.spawn(function()
        task.wait(4)
        while S.running do
            if C.auto_collect and _frag_sync_remote then
                pcall(function() _frag_sync_remote:InvokeServer() end)
            end
            task.wait(30)
        end
    end)
    task.spawn(function()
        task.wait(4)
        while S.running do
            local now = tick()
            if C.auto_collect and (now - _frag_last_press) >= FRAG_COLLECT_CD then
                local ch = LP.Character
                local root = ch and hrp(ch)
                if root then
                    local mp = root.Position
                    local best, best_dist, best_fresh = nil, FRAG_RADIUS + 1, nil
                    for inst in pairs(S.fragments) do
                        if is_alive(inst) and is_frag_visible(inst) then
                            local part = frag_part(inst)
                            if part then
                                local pos = part.Position
                                local d = (pos - mp).Magnitude
                                if d <= FRAG_RADIUS then
                                    local handle = _frag_handle_for(inst, pos)
                                    local key = handle or tostring(inst)
                                    local rej = _frag_rejected_until[key]
                                    if not rej or (now - rej) >= 10 then
                                        if not _frag_seen[inst] then _frag_seen[inst] = now end
                                        local fresh = (now - _frag_seen[inst]) < 30
                                        local better = false
                                        if not best then
                                            better = true
                                        elseif fresh and not best_fresh then
                                            better = true
                                        elseif fresh == best_fresh and d < best_dist then
                                            better = true
                                        end
                                        if better then
                                            best, best_dist, best_fresh = { inst = inst, part = part, handle = handle, pos = pos }, d, fresh
                                        end
                                    end
                                end
                            end
                        end
                    end
                    if best then
                        _frag_last_press = now
                        _press_interact()
                        local target = best
                        local target_key = target.handle or tostring(target.inst)
                        local last_direct = _frag_direct_last[target.inst]
                        if _frag_collect_remote and target.handle and (not last_direct or (now - last_direct) >= FRAG_DIRECT_CD) then
                            _frag_direct_last[target.inst] = now
                            task.delay(0.15, function()
                                if C.auto_collect and is_frag_visible(target.inst) then
                                    local rej = _frag_rejected_until[target_key]
                                    if not rej or (tick() - rej) >= 10 then
                                        pcall(function() _frag_collect_remote:FireServer(target.handle) end)
                                    end
                                end
                            end)
                        end
                    end
                end
            end
            if now - (S._frag_gc_at or 0) > 5 then
                S._frag_gc_at = now
                for inst in pairs(_frag_seen) do
                    if not is_alive(inst) then _frag_seen[inst] = nil; _frag_direct_last[inst] = nil end
                end
            end
            task.wait(0.2)
        end
    end)
end
end

------------ ignore fragment weight (remove fragment carry sprint slow) ------------
-- v7322 MovementController reads LocalPlayer:GetAttribute("CarriedCrates") in
-- SetSpeed and the live controller listens to that attribute's Changed signal.
-- While the toggle is ON we mirror the real server count and force the local
-- attribute to 0; turning it OFF restores the mirrored real count.
local apply_ignore_fragment_weight
do
    local real_count = 0
    local applying = false
    local function read_attr()
        local v = 0
        pcall(function() v = tonumber(LP:GetAttribute("CarriedCrates")) or 0 end)
        if v < 0 then v = 0 end
        return v
    end
    local function update_movement()
        pcall(function()
            local ps = LP:FindFirstChild("PlayerScripts") or LP:WaitForChild("PlayerScripts", 5)
            local ctrl = ps and ps:FindFirstChild("Controllers")
            local mc = ctrl and ctrl:FindFirstChild("MovementController")
            if not mc then return end
            local mod = require(mc)
            if type(mod) == "table" and type(mod.UpdateFragmentCount) == "function" then
                mod.UpdateFragmentCount()
            end
        end)
    end
    local function push()
        local target = C.ignore_fragment_weight and 0 or real_count
        applying = true
        if read_attr() ~= target then
            pcall(function() LP:SetAttribute("CarriedCrates", target) end)
        end
        update_movement()
        applying = false
    end
    apply_ignore_fragment_weight = push
    local function set_real(n)
        n = tonumber(n) or 0
        if n < 0 then n = 0 end
        real_count = n
        S.frag_count = n
        push()
    end

    local function on_attr_changed()
        if applying then return end
        local cur = read_attr()
        if C.ignore_fragment_weight then
            if cur ~= 0 then
                real_count = cur
                S.frag_count = cur
                push()
            end
        else
            real_count = cur
            S.frag_count = cur
        end
    end

    task.spawn(function()
        real_count = read_attr()
        S.frag_count = real_count
        pcall(function()
            local rs = game:GetService("ReplicatedStorage")
            local cr = rs:FindFirstChild("CombatRemotes")
            local sync = cr and cr:FindFirstChild("RequestFragmentSync")
            local upd = cr and cr:FindFirstChild("UpdateFragmentCount")
            if upd then
                S.conns.frag_count = upd.OnClientEvent:Connect(function(who, count)
                    if who == LP then set_real(count) end
                end)
            end
            if sync then
                task.spawn(function()
                    local ok, counts = pcall(function() return sync:InvokeServer() end)
                    if ok and type(counts) == "table" and counts[LP] ~= nil then
                        set_real(counts[LP])
                    end
                end)
            end
            S.conns.frag_attr = LP:GetAttributeChangedSignal("CarriedCrates"):Connect(on_attr_changed)
        end)
        push()
        while S.running do
            if C.ignore_fragment_weight then
                if read_attr() ~= 0 then push() end
            else
                local cur = read_attr()
                if cur ~= real_count then
                    if cur == 0 and real_count > 0 then
                        push()
                    else
                        real_count = cur
                        S.frag_count = cur
                    end
                end
            end
            task.wait(0.15)
        end
    end)
end

local get_weapon_name  -- forward declaration (defined in weapon detection section)

local WEAPON_EXH_ON_PARRY, ZOMBIE_KNOWN_HIT_TP, _npc_marker_tp, _npc_hit_tp, _npc_record_hit, _counter_backoff_until, _counter_fire_time, _counter_last_attacker, _counter_next_allowed
do
------------ smart auto-counter (weapon-aware + exhaustion-aware) ------------
-- Counter after a successful DeflectSuccess:
--   * ready moment = max(DEFLECT_ENDLAG.attack, block release + UNBLOCK_ENDLAG_ATTACK)
--   * press M1 at that moment, retry briefly while the game rejects/queues it
--   * never counter a non-final Naginata shaft phase while the blade is still coming
--   * skip party/clan/whitelisted attackers (parry itself still defends)
--   * smart mode checks range, attacker state, other threats, exhaustion worst case,
--     and per-attacker parry history before committing
local WEAPON_FASTEST_COMBO = { Katana = 3, Naginata = 1 }
WEAPON_EXH_ON_PARRY = { Katana = 17, Naginata = 22, Pistol = 15 }
local SMART_BACKOFF_TIME = 3
local COUNTER_FALLBACK_DELAY = 0.15
local UNBLOCK_ENDLAG_ATTACK = 0.10
local ZOMBIE_SWING_ANIM_IDS = { ["rbxassetid://100443143131164"] = true }
ZOMBIE_KNOWN_HIT_TP = { ["rbxassetid://100443143131164"] = 0.600 }
_npc_marker_tp = {}
_npc_hit_tp = {}

function _npc_record_hit(anim_key, tp)
    if not anim_key or type(tp) ~= "number" or tp <= 0.02 then return end
    local mk = _npc_marker_tp[anim_key]
    if mk then tp = math.clamp(tp, mk, mk + 0.30) end
    _npc_hit_tp[anim_key] = tp
end

local function _npc_calibrate_attacker(attacker_name)
    if type(attacker_name) ~= "string" then return end
    local now = tick()
    for _, inf in pairs(S.tracking) do
        if inf.npc and inf.anim_key and inf.track and inf.char and inf.char.Name == attacker_name
            and (inf.marker_hit or ZOMBIE_KNOWN_HIT_TP[inf.anim_key]) then
            local ok, tp = pcall(function()
                if inf.track.IsPlaying == true then return inf.track.TimePosition end
                return nil
            end)
            if (not ok or tp == nil) and inf.last_tp and (now - (inf.last_seen or 0)) < 0.20 then
                tp = inf.last_tp
            end
            if ok or tp ~= nil then _npc_record_hit(inf.anim_key, tp) end
        end
    end
end

_counter_backoff_until = 0
_counter_fire_time = 0
local _counter_last_event = 0
_counter_last_attacker = nil
local _counter_last_attacker_t = 0
_counter_next_allowed = 0
local _counter_attack_confirmed_at = 0
local _counter_last_press_at = 0
local _counter_last_reject = ""
local _counter_last_reject_at = 0
local _counter_stats = { fired = 0, skipped_exh = 0, skipped_combo = 0, skipped_backoff = 0, parried = 0 }

local function _press_m1()
    if not C.auto_counter or S.counter_locked or not S.is_active() then return false end
    if _isMobile and _inputDispatcher then
        pcall(function() _inputDispatcher.Touch("Attack", false) end)
        local ok = pcall(function() _inputDispatcher.Touch("Attack", true) end)
        if ok then
            task.delay(0.05, function() pcall(function() _inputDispatcher.Touch("Attack", false) end) end)
            task.delay(0.18, function() pcall(function() _inputDispatcher.Touch("Attack", false) end) end)
            return true
        end
    end
    if VIM then
        pcall(function() VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0) end)
        local ok = pcall(function() VIM:SendMouseButtonEvent(0, 0, 0, true, game, 0) end)
        task.delay(0.045, function() pcall(function() VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0) end) end)
        task.delay(0.18, function() pcall(function() VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0) end) end)
        return ok
    end
    if mouse1press then
        pcall(mouse1press)
        task.delay(0.045, function() pcall(function() if mouse1release then mouse1release() end end) end)
        task.delay(0.18, function() pcall(function() if mouse1release then mouse1release() end end) end)
        return true
    end
    return false
end

S.cancel_counter = function()
    _counter_fire_time = 0
    _counter_last_event = 0
    _counter_next_allowed = 0
    _counter_last_attacker = nil
    if _isMobile and _inputDispatcher then
        pcall(function() _inputDispatcher.Touch("Attack", false) end)
    elseif VIM then
        pcall(function() VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0) end)
    elseif mouse1release then
        pcall(mouse1release)
    end
end

local function _is_our_defender(v)
    if v == nil then return true end
    local mc = LP.Character
    if v == mc or v == LP then return true end
    local tv = type(v)
    if type(typeof) == "function" then tv = typeof(v) end
    if tv == "Instance" then
        if v:IsA("Player") then return v == LP end
        if mc and v:IsDescendantOf(mc) then return true end
        return false
    end
    if type(v) == "string" then
        return v == LP.Name or v == LP.DisplayName or (mc ~= nil and v == mc.Name)
    end
    return false
end

local function _our_attack_playing()
    local mc = LP.Character
    if not mc then return false end
    local anim = get_anim and get_anim(mc)
    if not anim then return false end
    local ok, tracks = pcall(anim.GetPlayingAnimationTracks, anim)
    if not ok or not tracks then return false end
    for _, tr in ipairs(tracks) do
        if tr.Animation and ATTACKS[tr.Animation.AnimationId] and tr.Speed > 0 then return true end
    end
    return false
end

local function _counter_swing(first_delay, attacker_char, attacker_name, attacker_is_npc)
    local fire_id = _counter_fire_time
    local attempt_noted = false
    local function still_valid()
        if not C.auto_counter or S.counter_locked then return false end
        if not S.is_active() then return false end
        if _counter_fire_time <= 0 or _counter_fire_time ~= fire_id then return false end
        if C.smart_counter and S._smart_counter_gate then
            local okg = S._smart_counter_gate(attacker_name, attacker_char, attacker_is_npc, fire_id)
            if not okg then return false end
        end
        return true
    end
    local function face_attacker(mc)
        local ah = attacker_char and attacker_char.Parent and hrp(attacker_char)
        local mh = hrp(mc)
        if ah and mh then pcall(function() snap_face(mh, ah) end) end
    end
    local function do_press()
        local mc = LP.Character
        if not mc or not alive(mc) then return false end
        if _our_attack_playing() then return false end
        if not attempt_noted and S._smart_note_attempt then
            attempt_noted = true
            S._smart_note_attempt(attacker_name)
        end
        face_attacker(mc)
        local ok = _press_m1()
        _counter_last_press_at = tick()
        return ok
    end
    task.delay(first_delay, function()
        if not still_valid() then return end
        if _counter_attack_confirmed_at > _counter_fire_time then return end
        if not do_press() then return end
        local press_at = _counter_last_press_at
        task.spawn(function()
            local retries = 0
            local last_press = press_at
            local next_try_at = press_at + 0.115
            local last_reject_seen = 0
            while retries < 6 do
                task.wait(0.02)
                if not still_valid() then return end
                local now_i = tick()
                if _counter_attack_confirmed_at >= last_press - 0.01 then return end
                if _our_attack_playing() then return end
                local rej_new = _counter_last_reject_at >= last_press - 0.01 and _counter_last_reject_at > last_reject_seen
                if rej_new then
                    last_reject_seen = _counter_last_reject_at
                    local rr = tostring(_counter_last_reject or "")
                    if rr == "STUNNED" or rr == "GUARD_BROKEN" or rr == "DODGING"
                        or rr == "WEAPON_SHEATHED" or rr == "COMMITTED"
                        or rr == "ALREADY_ATTACKING" then
                        return
                    end
                    next_try_at = now_i
                end
                if now_i - _counter_fire_time > 0.9 then return end
                if now_i >= next_try_at then
                    local mc = LP.Character
                    if not mc or not alive(mc) then return end
                    if C.smart_counter and S._smart_counter_gate then
                        if not S._smart_counter_gate(attacker_name, attacker_char, attacker_is_npc, fire_id) then return end
                    end
                    retries += 1
                    face_attacker(mc)
                    _press_m1()
                    _counter_last_press_at = tick()
                    last_press = _counter_last_press_at
                    next_try_at = last_press + 0.115
                end
            end
        end)
    end)
end

task.spawn(function()
    while S.running do
        task.wait(0.25)
        if _counter_fire_time > 0 and tick() - _counter_fire_time > 2.0 then
            _counter_fire_time = 0
        end
    end
end)

do
    pcall(function()
        local rs = game:GetService("ReplicatedStorage")
        local cr = rs:FindFirstChild("CombatRemotes") or rs:WaitForChild("CombatRemotes", 10)
        if not cr then return end
        if S._counter_pending_p2 == nil then S._counter_pending_p2 = {} end

        local deflected_back = cr:FindFirstChild("DeflectedKnockback")
        if deflected_back and deflected_back:IsA("RemoteEvent") then
            S.conns.counter_parried = deflected_back.OnClientEvent:Connect(function(...)
                local t = tick()
                local parrier = select(1, ...)
                if type(parrier) == "string" and S._smart_note_parried then S._smart_note_parried(parrier) end
                if _counter_fire_time <= 0 then return end
                if t - _counter_fire_time > 2.0 then _counter_fire_time = 0; return end
                local back = C.smart_counter and SMART_BACKOFF_TIME or C.counter_backoff
                _counter_backoff_until = t + back
                _counter_stats.parried += 1
                _counter_fire_time = 0
            end)
        end

        local confirmed = cr:FindFirstChild("AttackConfirmed")
        if confirmed and confirmed:IsA("RemoteEvent") then
            S.conns.counter_confirmed = confirmed.OnClientEvent:Connect(function(...)
                local me = LP.Character
                if not me then return end
                local t = tick()
                local c_args = { ... }
                for i = 1, select("#", ...) do
                    if select(i, ...) == me then
                        _counter_attack_confirmed_at = t
                        local nxt = tonumber(c_args[3])
                        if nxt and nxt >= 1 and nxt <= 4 then S.my_combo_next = math.floor(nxt) end
                        break
                    end
                end
            end)
        end

        local rejected = cr:FindFirstChild("AttackRejected")
        if rejected and rejected:IsA("RemoteEvent") then
            S.conns.counter_rejected = rejected.OnClientEvent:Connect(function(...)
                local t = tick()
                local args = { ... }
                _counter_last_reject = tostring(args[1] or "?")
                _counter_last_reject_at = t
                if args[3] == LP.Character and type(args[5]) == "number" then
                    local rev = math.floor(args[5])
                    if rev >= 1 and rev <= 4 then S.my_combo_next = rev end
                end
            end)
        end

        local block_hit = cr:FindFirstChild("BlockImpact")
        if block_hit and block_hit:IsA("RemoteEvent") then
            S.conns.counter_blockimpact = block_hit.OnClientEvent:Connect(function(attacker_name, defender_char)
                if _is_our_defender(defender_char) then
                    if S._counter_pending_p2 and type(attacker_name) == "string" then
                        S._counter_pending_p2[attacker_name] = nil
                    end
                    _npc_calibrate_attacker(attacker_name)
                end
            end)
        end

        local deflect = cr:FindFirstChild("DeflectSuccess")
        if not deflect then return end
        S.conns.counter_deflect = deflect.OnClientEvent:Connect(function(attacker_name, defender_char, endlag_data, flag, meta)
            local my_char = LP.Character
            local ours = _is_our_defender(defender_char)
            local now_t = tick()
            local server_delta = nil
            if type(endlag_data) == "table" and type(endlag_data.attack) == "number" then
                server_delta = endlag_data.attack - workspace:GetServerTimeNow()
            end
            if not ours then return end

            -- ---- non-final phase protection (Naginata two-phase attacks) ----
            do
                local mp_char = nil
                for _, ent in ipairs(S.combat_ents or {}) do
                    if ent.char and ent.char.Name == attacker_name then mp_char = ent.char; break end
                end
                if not mp_char and type(attacker_name) == "string" then
                    local horde = workspace:FindFirstChild("HordeZombies")
                    mp_char = (horde and horde:FindFirstChild(attacker_name)) or workspace:FindFirstChild(attacker_name)
                end
                local last_atk = type(attacker_name) == "string" and S.last_parry_atk and S.last_parry_atk[attacker_name] or nil
                local atk_def = nil
                if last_atk and last_atk.weapon and last_atk.name then
                    atk_def = ATTACK_BY_NAME[last_atk.weapon .. "." .. last_atk.name]
                end
                local tr_tp, tr_id, tr_spd = nil, nil, 1
                if mp_char then
                    local ma = get_anim and get_anim(mp_char)
                    if ma then
                        local ok_t, trs = pcall(ma.GetPlayingAnimationTracks, ma)
                        if ok_t and type(trs) == "table" then
                            local best = nil
                            for _, tr in ipairs(trs) do
                                local tid = tr.Animation and tr.Animation.AnimationId
                                local tatk = tid and ATTACKS[tid]
                                if tatk and (not atk_def or (tatk.weapon == atk_def.weapon and tatk.name == atk_def.name)) then
                                    local ok_p, tp = pcall(function() return tr.TimePosition end)
                                    local ok_s, sp = pcall(function() return tr.Speed end)
                                    if ok_p and type(tp) == "number" then
                                        local c = { atk = tatk, tp = tp, id = tid, spd = (ok_s and type(sp) == "number" and sp > 0.05) and sp or 1 }
                                        if not best or c.tp < best.tp then best = c end
                                    end
                                end
                            end
                            if best then
                                atk_def = best.atk; tr_tp = best.tp; tr_id = best.id; tr_spd = best.spd
                            end
                        end
                    end
                end
                local meta_kind = type(meta) == "table" and tostring(meta.kind or "") or ""
                local secondary_hit = (meta_kind == "secondary" or meta_kind == "secbox" or meta_kind == "shaft")
                local final_primary = (meta_kind == "primary" or meta_kind == "blade")
                local aname = tostring(attacker_name or "?")
                local pend = S._counter_pending_p2[aname]
                if pend and pend.until_t and now_t >= pend.until_t then
                    S._counter_pending_p2[aname] = nil
                    pend = nil
                end
                local multi_phase = atk_def ~= nil and atk_def.hit2 ~= nil
                local def_phase = nil
                if S._last_deflect_phase_at and (now_t - S._last_deflect_phase_at) < 0.30 then
                    def_phase = S._last_deflect_phase
                end
                if def_phase == 2 then
                    final_primary = true
                    secondary_hit = false
                elseif def_phase == 1 and multi_phase then
                    secondary_hit = true
                end
                if multi_phase and pend and not secondary_hit and not final_primary then
                    if tr_tp == nil or tr_tp >= (atk_def.hit2 - 0.06) then final_primary = true end
                end
                local future_guard = guard_future_pending and guard_future_pending(tick()) or false
                local non_final = false
                if multi_phase then
                    if secondary_hit then non_final = true
                    elseif final_primary then non_final = false
                    elseif tr_tp and tr_tp < (atk_def.hit2 - 0.03) then non_final = true
                    elseif future_guard then non_final = true
                    elseif pend then non_final = false
                    elseif tr_tp == nil then non_final = true
                    end
                elseif secondary_hit and not final_primary and future_guard then
                    non_final = true
                elseif (not atk_def) and future_guard and not final_primary then
                    non_final = true
                end
                if non_final then
                    local wend_est = now_t + 0.45
                    if atk_def and multi_phase then
                        local tp0 = tr_tp or atk_def.hit or 0
                        local spd0 = tr_spd or 1
                        local rem2 = math.max(0, (atk_def.hit2 - tp0) / spd0)
                        local wanim_end = atk_def.hit2end or (atk_def.hit2 + 0.25)
                        local remend = math.max(0, (wanim_end - tp0) / spd0)
                        wend_est = now_t + remend
                        if not future_guard and mp_char then
                            local lead0 = math.min(PARRY_LEAD + (S._ping_lead_s or S._ping_s or 0), PARRY_LEAD_MAX)
                            local kkey = "safety|" .. aname .. "|" .. tostring(math.floor((now_t + rem2) * 1000))
                            guard_demand(kkey, now_t + rem2 - lead0, now_t + rem2, now_t + remend,
                                aname .. "|p2safe",
                                { char = mp_char, peak_dot = 1, attack_key = "safety|" .. aname .. "|" .. tostring(atk_def.hit2),
                                  weapon = atk_def.weapon, anim_id = tr_id, force_fresh = true })
                            if tr_id then
                                local tpref = tostring(mp_char) .. "|" .. tostring(tr_id) .. "|"
                                for tk, tinf in pairs(S.tracking) do
                                    if type(tk) == "string" and tk:sub(1, #tpref) == tpref then
                                        tinf.phase = 2
                                        tinf.reacted = true
                                    end
                                end
                            end
                        end
                    end
                    S._counter_pending_p2[aname] = { until_t = wend_est + 0.15 }
                    return
                end
                S._counter_pending_p2[aname] = nil
            end

            if guard_future_pending and guard_future_pending(tick()) then return end
            _npc_calibrate_attacker(attacker_name)
            if C.parry_visual then flash_parry() end
            if not C.auto_counter or S.counter_locked then return end
            if not S.is_active() then return end
            if not my_char or not alive(my_char) then return end

            local now = tick()
            if now < _counter_next_allowed then return end
            if (now - _counter_last_event) < 0.05 then return end

            local attacker_char = nil
            for _, ent in ipairs(S.combat_ents) do
                if ent.char and ent.char.Name == attacker_name then attacker_char = ent.char; break end
            end
            if not attacker_char and type(attacker_name) == "string" then
                local horde = workspace:FindFirstChild("HordeZombies")
                if horde then attacker_char = horde:FindFirstChild(attacker_name) end
                if not attacker_char then attacker_char = workspace:FindFirstChild(attacker_name) end
            end
            local attacker_player = nil
            if attacker_char then attacker_player = Players:GetPlayerFromCharacter(attacker_char) end
            if not attacker_player and type(attacker_name) == "string" then
                attacker_player = Players:FindFirstChild(attacker_name)
            end
            local attacker_is_npc = attacker_player == nil
            if attacker_char and not should_react(attacker_char) then return end

            local same_debounce = attacker_is_npc and 0.25 or 0.9
            if attacker_name == _counter_last_attacker and (now - _counter_last_attacker_t) < same_debounce then
                return
            end

            -- exhaustion / backoff safety (NPCs cannot parry our counter)
            if not attacker_is_npc then
                if C.smart_counter then
                    local my_weapon = get_weapon_name(my_char) or "Katana"
                    local parry_cost = WEAPON_EXH_ON_PARRY[my_weapon] or 22
                    if S.my_exhaustion + parry_cost >= 95 then
                        _counter_stats.skipped_exh += 1
                        return
                    end
                    if now < _counter_backoff_until then
                        _counter_stats.skipped_backoff += 1
                        return
                    end
                else
                    if S.my_exhaustion >= C.counter_exh then
                        _counter_stats.skipped_exh += 1
                        return
                    end
                    if now < _counter_backoff_until then
                        _counter_stats.skipped_backoff += 1
                        return
                    end
                end
            end

            -- fast strike: only swing when our next combo animation is the fastest
            if C.fast_strike then
                local my_weapon = get_weapon_name(my_char) or S.my_weapon
                local next_idx = S.my_combo_next or 1
                local allowed
                if my_weapon == "Pistol" then
                    allowed = true
                else
                    local fastest_idx = WEAPON_FASTEST_COMBO[my_weapon]
                    allowed = fastest_idx ~= nil and next_idx == fastest_idx
                end
                if not allowed then
                    _counter_stats.skipped_combo += 1
                    return
                end
            end

            if C.smart_counter and S._smart_plan then
                local plan = S._smart_plan(attacker_name, attacker_char, attacker_is_npc, my_char, now)
                if not plan.ok then return end
            elseif not attacker_is_npc then
                -- non-smart path: never counter a nearby player (their next queued swing
                -- would land while our own attack locks the guard)
                local ar2 = attacker_char and attacker_char.Parent and hrp(attacker_char)
                local mr2 = my_char and hrp(my_char)
                if ar2 and mr2 then
                    local dist2 = (ar2.Position - mr2.Position).Magnitude
                    local aw2 = get_weapon_name and get_weapon_name(attacker_char) or "Katana"
                    local areach2 = (WEAPON_RANGE and WEAPON_RANGE[aw2]) or 9
                    if dist2 <= areach2 + 4.0 then return end
                end
            end

            local deflect_ready = 0
            if server_delta and server_delta > -0.25 and server_delta < 1.0 then deflect_ready = server_delta end
            local block_ready = 0
            if block_release_at and block_release_at > 0 then
                block_ready = (block_release_at - now_t) + UNBLOCK_ENDLAG_ATTACK
            end
            if _repress_at and _repress_at > 0 and _repress_at > now_t then
                block_ready = math.max(block_ready, (_repress_at - now_t) + (_repress_hold or 0) + UNBLOCK_ENDLAG_ATTACK)
            end
            local pre = math.max(deflect_ready, block_ready, 0)
            local delay
            if pre <= 0 and server_delta == nil then
                delay = COUNTER_FALLBACK_DELAY
            else
                delay = math.clamp(pre + 0.004, 0.0, 0.85)
            end

            _counter_last_event = now
            _counter_last_attacker = attacker_name
            _counter_last_attacker_t = now
            _counter_next_allowed = now + 0.30
            _counter_fire_time = tick()
            _counter_stats.fired += 1
            _counter_swing(delay, attacker_char, attacker_name, attacker_is_npc)
        end)
    end)
end
end

-- lore system (v5.74 rewrite; data tables from LoreItemData + LoreZoomConfig dump)
-- 18 collectibles (LoreZoom_Collect) + 10 viewables (LoreZoom_View)
local LORE_DATA, is_lore_collected, lore_display_key, lore_progress
do
local LORE_TAG_COLLECT = "LoreZoom_Collect"
local LORE_TAG_VIEW    = "LoreZoom_View"

LORE_DATA = {
    -- collectibles (physical items you pick up)
    Coin_SancPuzzle       = { name = "Rusted Coin",          reward = 50,  kind = "collect" },
    Book_SancPuzzle       = { name = "Lost Journal",         reward = 75,  kind = "collect" },
    Flower_SancPuzzle     = { name = "A Token Flower",       reward = 60,  kind = "collect" },
    Photograph_SancPuzzle = { name = "Weathered Photograph",  reward = 100, kind = "collect" },
    ModifiedRadio         = { name = "IA Field Scanner",     reward = 100, kind = "collect" },
    TornPage              = { name = "Torn Page",            reward = 100, kind = "collect" },
    USBDrive              = { name = "USB Drive",            reward = 75,  kind = "collect" },
    DisruptorScrap        = { name = "Disruptor Scrap",      reward = 100, kind = "collect" },
    HordeResiduum         = { name = "Horde Residuum",       reward = 100, kind = "collect" },
    LightBadge            = { name = "Light Badge",          reward = 100, kind = "collect" },
    AngelCoreFragment     = { name = "Core Casing",          reward = 100, kind = "collect" },
    ADFieldFragment       = { name = "Crystallised Fragment", reward = 100, kind = "collect" },
    ModifiedConsoleBox    = { name = "AD Field Detector",    reward = 100, kind = "collect" },
    LostSpectacles        = { name = "Lost Spectacles",      reward = 100, kind = "collect" },
    GeigerCounter         = { name = "Geiger Counter",       reward = 100, kind = "collect" },
    SignetRing            = { name = "Bloodline Signet Ring", reward = 100, kind = "collect" },
    AEGISKeycard          = { name = "AEGIS Keycard",        reward = 100, kind = "collect" },
    Batteries             = { name = "Batteries",            reward = 100, kind = "collect" },
    -- viewables (documents/notes you read in place)
    ChurchMaintenanceLog          = { name = "Church Log",           kind = "view" },
    SanctuaryNote                 = { name = "Sanctuary Note",       kind = "view" },
    SupplyManifest                = { name = "Supply Manifest",      kind = "view" },
    IAFieldReport                 = { name = "IA Report",            kind = "view" },
    AtmosphericInterferenceReport = { name = "Atmos. Report",        kind = "view" },
    ADFieldNewspaper              = { name = "AD Newspaper",         kind = "view" },
    ADFieldDiscoveryLetter        = { name = "Discovery Letter",     kind = "view" },
    LeylineNewspaper              = { name = "Leyline Newspaper",    kind = "view" },
    ADFieldReport                 = { name = "AD Report",            kind = "view" },
    AEGISRecruitmentPoster        = { name = "AEGIS Poster",         kind = "view" },
}
local LORE_TOTAL_COLLECT = 18
local LORE_TOTAL_ALL = 0
for _ in pairs(LORE_DATA) do LORE_TOTAL_ALL += 1 end

local LORE_WAYPOINTS = {
    -- viewable documents (confirmed from dump)
    ChurchMaintenanceLog          = Vector3.new(-72, -90, 928),
    SanctuaryNote                 = Vector3.new(-378, 10, 1400),
    SupplyManifest                = Vector3.new(27, -120, 840),
    IAFieldReport                 = Vector3.new(-406, 10, 1522),
    AtmosphericInterferenceReport = Vector3.new(-366, 7, 1516),
    ADFieldNewspaper              = Vector3.new(-286, -163, 1158),
    ADFieldDiscoveryLetter        = Vector3.new(-364, 7, 1193),
    LeylineNewspaper              = Vector3.new(-364, 10, 1334),
    ADFieldReport                 = Vector3.new(-405, 10, 1522),
    AEGISRecruitmentPoster        = Vector3.new(-426, 49, 1265),
    -- sanctuary puzzle items (near Counter Bell area)
    Coin_SancPuzzle               = Vector3.new(-376, 10, 1333),
    Book_SancPuzzle               = Vector3.new(-377, 10, 1334),
    Flower_SancPuzzle             = Vector3.new(-377, 10, 1334),
    Photograph_SancPuzzle         = Vector3.new(-377, 10, 1333),
    -- collectible items: estimated positions from description clues + dump
    LightBadge                    = Vector3.new(-459, 35, 1441),   -- near Rover (RequiredLoreId)
    Batteries                     = Vector3.new(-365, 10, 1400),   -- near Projector (RequiredLoreId)
    GeigerCounter                 = Vector3.new(-577, 6, 1524),    -- Lost Cavern (via CaveTrapdoor)
    SignetRing                    = Vector3.new(-72, -90, 928),    -- Church shrine (candles area)
}

local ENTRANCE_WAYPOINTS = {
    { name = "Cave (Light Badge)", pos = Vector3.new(-577, 12, 1524),  area = "Lost Cavern", note = "bow at statue inside" },
    { name = "Tunnel Entrance",    pos = Vector3.new(-398, 6, 1356),   area = "Underground" },
    { name = "Sanctuary Door",     pos = Vector3.new(-405, 14, 1359),  area = "Sanctuary" },
    { name = "Church (underground)", pos = Vector3.new(-72, -90, 928), area = "ForgottenChurch" },
    { name = "Lab (underground)",  pos = Vector3.new(-256, -160, 769), area = "Underground Lab" },
}

local LORE_ENTRANCE_TAGS = {
    { tag = "Sewer_Entrance",      name = "Sewer Manhole",  area = "Sewer" },
    { tag = "Cave_Entrance",       name = "Cave Entrance",  area = "Lost Cavern" },
    { tag = "Tunnel_Entrance",     name = "Tunnel Entrance", area = "Underground" },
    { tag = "Church_EntranceDest", name = "Church Entry",  area = "ForgottenChurch" },
    { tag = "Training_Entrance",   name = "Training Hall",  area = "Training" },
}

function is_lore_collected(key)
    if S.lore_collected[key] then return true end
    local ok, attr = pcall(function() return LP:GetAttribute("Lore_" .. tostring(key)) end)
    if ok and attr == true then
        S.lore_collected[key] = true
        return true
    end
    return false
end

function lore_display_key(key)
    local d = LORE_DATA[key]
    return d and d.name or key
end

function lore_progress()
    local n = 0
    for key in pairs(S.lore_collected) do
        local d = LORE_DATA[key]
        if d and d.kind == "collect" then n += 1 end
    end
    return n, LORE_TOTAL_COLLECT
end

local function lore_part_pos(inst)
    if not inst then return nil end
    if inst:IsA("BasePart") then return inst.Position end
    local ok, p = pcall(function()
        if inst:IsA("Model") then
            local pp = inst.PrimaryPart or inst:FindFirstChildWhichIsA("BasePart")
            return pp and pp.Position
        end
        local pp = inst:FindFirstChildWhichIsA("BasePart", true)
        return pp and pp.Position
    end)
    return ok and p or nil
end

local function register_lore_inst(inst, key)
    if not is_alive(inst) then return end
    S.lore_items[inst] = key
    local pos = lore_part_pos(inst)
    if pos then
        local existing = S.lore_positions[key]
        if existing then
            existing.inst = inst
            existing.pos = pos
        else
            local d = LORE_DATA[key]
            S.lore_positions[key] = { pos = pos, inst = inst, kind = d and d.kind or "collect" }
        end
    end
end

local function rescan_lore()
    for _, tag in ipairs({ LORE_TAG_COLLECT, LORE_TAG_VIEW }) do
        local ok, tagged = pcall(CS.GetTagged, CS, tag)
        if ok and type(tagged) == "table" then
            for _, inst in ipairs(tagged) do
                if is_alive(inst) and not S.lore_items[inst] then
                    register_lore_inst(inst, inst.Name)
                end
            end
        end
    end
    pcall(function()
        local map = workspace:FindFirstChild("Map")
        local folder = map and map:FindFirstChild("Lore")
        if folder then
            for _, obj in ipairs(folder:GetChildren()) do
                if not S.lore_items[obj] and (obj:FindFirstChildOfClass("Highlight") or LORE_DATA[obj.Name]) then
                    register_lore_inst(obj, obj.Name)
                end
            end
        end
    end)
end

-- remote collection state
pcall(function()
    local rs = game:GetService("ReplicatedStorage")
    local cr = rs:FindFirstChild("CombatRemotes")
    if not cr then return end
    local sync_ev = cr:FindFirstChild("LoreCollectionSync")
    local req_ev = cr:FindFirstChild("RequestLoreCollectionSync")
    local coll_ev = cr:FindFirstChild("LoreCollected")
    if sync_ev then
        S.conns.lore_sync = sync_ev.OnClientEvent:Connect(function(arr)
            if type(arr) == "table" then
                for _, key in ipairs(arr) do S.lore_collected[key] = true end
                S.lore_sync_done = true
            end
        end)
    end
    if coll_ev then
        S.conns.lore_collected = coll_ev.OnClientEvent:Connect(function(key)
            if key ~= nil then S.lore_collected[key] = true end
        end)
    end
    if req_ev and req_ev.FireServer then
        pcall(function() req_ev:FireServer() end)
    end
end)

-- static waypoints (shown even when the instance is not streamed)
for key, pos in pairs(LORE_WAYPOINTS) do
    if not S.lore_positions[key] then
        local d = LORE_DATA[key]
        S.lore_positions[key] = { pos = pos, inst = nil, kind = d and d.kind or "collect" }
    end
end
for i, ent in ipairs(ENTRANCE_WAYPOINTS) do
    local key = "_entrance_" .. i
    if not S.lore_positions[key] then
        S.lore_positions[key] = { pos = ent.pos, inst = nil, kind = "entrance", ename = ent.name, earea = ent.area, enote = ent.note }
    end
end

local function discover_entrances()
    for _, et in ipairs(LORE_ENTRANCE_TAGS) do
        local ok, tagged = pcall(CS.GetTagged, CS, et.tag)
        if ok and type(tagged) == "table" then
            for _, inst in ipairs(tagged) do
                local ikey = "_edyn_" .. et.tag .. "_" .. tostring(inst)
                if not S.lore_positions[ikey] then
                    local pos = lore_part_pos(inst)
                    if pos then
                        local dupe = false
                        for _, ex in pairs(S.lore_positions) do
                            if ex.kind == "entrance" and ex.pos and (ex.pos - pos).Magnitude < 15 then
                                dupe = true; break
                            end
                        end
                        if not dupe then
                            S.lore_positions[ikey] = { pos = pos, inst = inst, kind = "entrance", ename = et.name, earea = et.area }
                        end
                    end
                end
            end
        end
    end
end
pcall(discover_entrances)

pcall(function()
    rescan_lore()
    for _, tag in ipairs({ LORE_TAG_COLLECT, LORE_TAG_VIEW }) do
        CS:GetInstanceAddedSignal(tag):Connect(function(i)
            if is_alive(i) then register_lore_inst(i, i.Name) end
        end)
        CS:GetInstanceRemovedSignal(tag):Connect(function(i)
            S.lore_items[i] = nil
        end)
    end
    workspace.DescendantAdded:Connect(function(inst)
        if inst:IsA("Highlight") then
            local parent = inst.Parent
            if parent and not S.lore_items[parent] and (LORE_DATA[parent.Name] or CS:HasTag(parent, LORE_TAG_COLLECT) or CS:HasTag(parent, LORE_TAG_VIEW)) then
                register_lore_inst(parent, parent.Name)
            end
            return
        end
        if LORE_DATA[inst.Name] and not S.lore_items[inst]
            and (CS:HasTag(inst, LORE_TAG_COLLECT) or CS:HasTag(inst, LORE_TAG_VIEW)) then
            register_lore_inst(inst, inst.Name)
        end
    end)
end)

task.spawn(function()
    task.wait(6)
    while S.running do
        rescan_lore()
        pcall(discover_entrances)
        for inst, key in pairs(S.lore_items) do
            if not is_alive(inst) then
                S.lore_items[inst] = nil
                local wp = S.lore_positions[key]
                if wp then wp.inst = nil end
            end
        end
        task.wait(15)
    end
end)
end

-- weapon detection (character child Model named "*Rig"; @WeaponDrawn attribute)
function get_weapon_name(char)
    if not char then return nil end
    local now = tick()
    local cached = weapon_cache[char]
    if cached and (now - cached.t) < WEAPON_CACHE_TTL then return cached.name end
    local ok, children = pcall(char.GetChildren, char)
    if not ok then return nil end
    for _, child in ipairs(children) do
        if child:IsA("Model") then
            local n = child.Name
            if n:find("Rig") then
                local wname = n:gsub("Rig$", "")
                weapon_cache[char] = { name = wname, t = now }
                return wname
            end
        end
    end
    weapon_cache[char] = { name = nil, t = now }
    return nil
end

local function is_weapon_drawn(char)
    if not char then return false end
    local ok, val = pcall(char.GetAttribute, char, "WeaponDrawn")
    return ok and val == true
end

------------ combat engine (arena-aware, multi-threat) - v5.76 rewrite ------------
-- Smart counter decision engine (weapon reach, exhaustion worst case, attacker
-- state, other incoming threats, parry history, busy windows).
do
    local CLASH_IDS = {
        ["rbxassetid://117231732378688"] = true,
        ["rbxassetid://99921111568749"] = true,
        ["rbxassetid://120290689231168"] = true,
    }
    local STUN_IDS = {
        ["rbxassetid://102259327939475"] = true,
        ["rbxassetid://108161244568043"] = true,
        ["rbxassetid://132004916684201"] = true,
        ["rbxassetid://92326148265035"] = true,
        ["rbxassetid://121832169938358"] = true,
    }
    local BLOCK_IDS = {
        ["rbxassetid://87085232234816"] = true,
        ["rbxassetid://78914373953800"] = true,
        ["rbxassetid://88853390774918"] = true,
    }
    local DODGE_IDS = {
        ["rbxassetid://120920193141561"] = true,
        ["rbxassetid://122190642580381"] = true,
        ["rbxassetid://124922382801957"] = true,
        ["rbxassetid://126473800684261"] = true,
        ["rbxassetid://127984225077746"] = true,
        ["rbxassetid://135685090911196"] = true,
        ["rbxassetid://135716418208995"] = true,
        ["rbxassetid://135801963397777"] = true,
        ["rbxassetid://72269977485648"] = true,
        ["rbxassetid://90135887696057"] = true,
        ["rbxassetid://104703493680529"] = true,
        ["rbxassetid://123592940038517"] = true,
        ["rbxassetid://86963674351448"] = true,
        ["rbxassetid://92927020871867"] = true,
        ["rbxassetid://82938946703192"] = true,
    }
    local SMART_HIT_TIME = { Katana = 0.55, Naginata = 0.517, Pistol = 0.50 }
    local SMART_SWING_COST = 2
    local SMART_ACTION_LATENCY = 0.10
    S._counter_hist = S._counter_hist or {}
    S._counter_busy = S._counter_busy or {}

    local function playing_tracks(ch)
        local a = get_anim and get_anim(ch)
        if not a then return nil end
        local ok, trs = pcall(a.GetPlayingAnimationTracks, a)
        if ok and type(trs) == "table" then return trs end
        return nil
    end

    local function track_remaining(tr)
        if not tr then return 0 end
        local ok1, len = pcall(function() return tr.Length end)
        local ok2, tp = pcall(function() return tr.TimePosition end)
        local ok3, spd = pcall(function() return tr.Speed end)
        if not ok1 or not ok2 then return 0 end
        len = tonumber(len) or 0
        tp = tonumber(tp) or 0
        local sp = (ok3 and type(spd) == "number" and spd > 0.1) and spd or 1
        return math.max(0, (len - tp) / sp)
    end

    local function analyze_char(ch, now, want_threats)
        local out = { busy_until = 0, blocking = false, dodging = false, threat_in = nil, fresh_attack = false, attack_in = nil }
        local trs = playing_tracks(ch)
        if not trs then return out end
        for _, tr in ipairs(trs) do
            local id = tr.Animation and tr.Animation.AnimationId
            if id and id ~= "" then
                if CLASH_IDS[id] then
                    local rem = track_remaining(tr)
                    if rem > 0.02 then out.busy_until = math.max(out.busy_until, now + rem + 0.03) end
                elseif STUN_IDS[id] then
                    local rem = math.max(track_remaining(tr), 0.40)
                    out.busy_until = math.max(out.busy_until, now + rem + 0.03)
                elseif BLOCK_IDS[id] then
                    out.blocking = true
                elseif DODGE_IDS[id] then
                    if track_remaining(tr) > 0.03 then out.dodging = true end
                else
                    local atk = ATTACKS[id]
                    if atk then
                        local ok1, tp = pcall(function() return tr.TimePosition end)
                        local ok2, spd = pcall(function() return tr.Speed end)
                        tp = tonumber(tp) or 0
                        local sp = (ok2 and type(spd) == "number" and spd > 0.05) and spd or 1
                        local nh = atk.hit
                        if atk.hit2 and tp >= (atk.hit - 0.02) then nh = atk.hit2 end
                        local rem = (nh - tp) / sp
                        if want_threats and rem >= -0.03 and rem <= 0.9 then
                            if not out.threat_in or rem < out.threat_in then out.threat_in = rem end
                        end
                        if tp < 0.18 and rem > 0.02 then
                            out.fresh_attack = true
                            if not out.attack_in or rem < out.attack_in then out.attack_in = rem end
                        end
                    end
                end
            end
        end
        return out
    end

    local function resolve_char(name, ch)
        if ch and ch.Parent then return ch end
        if type(name) ~= "string" then return nil end
        local horde = workspace:FindFirstChild("HordeZombies")
        local found = horde and horde:FindFirstChild(name)
        if found then return found end
        return workspace:FindFirstChild(name)
    end

    local function list_char(name, ch)
        if ch and ch.Parent then return ch end
        if type(name) ~= "string" then return nil end
        local plr = Players:FindFirstChild(name)
        if plr and plr.Character then return plr.Character end
        return nil
    end

    local function other_threat(attacker_name, my_char, now, window_s)
        local me = hrp(my_char)
        if not me then return nil end
        for _, ent in ipairs(S.combat_ents or {}) do
            local ch = ent.char
            if ch and ch ~= my_char and ch.Name ~= attacker_name and should_react(ch) then
                local er = hrp(ch)
                if er and (er.Position - me.Position).Magnitude <= 15 then
                    local st = analyze_char(ch, now, true)
                    if st.threat_in and st.threat_in <= window_s then return st.threat_in, ch end
                end
            end
        end
        return nil
    end

    local function hit_time_for(weapon, dist)
        if weapon == "Pistol" then
            return (SMART_HIT_TIME[weapon] or 0.5) + (dist or 0) / PISTOL_PROJ_SPEED
        end
        return SMART_HIT_TIME[weapon] or 0.55
    end

    local function history_for(name)
        local h = S._counter_hist[name]
        if not h then
            h = { attempts = 0, parried = 0, last_parry = 0, last = 0 }
            S._counter_hist[name] = h
        end
        return h
    end

    local function evaluate(attacker_name, attacker_char, attacker_is_npc, my_char, now, stage)
        if not my_char or not alive(my_char) then return false, "no_char" end
        local my_root = hrp(my_char)
        if not my_root then return false, "no_root" end
        if not is_weapon_drawn(my_char) then return false, "sheathed" end
        local my_weapon = get_weapon_name(my_char)
        if not my_weapon or my_weapon == "?" then my_weapon = S.my_weapon end
        if not my_weapon or my_weapon == "?" then return false, "no_weapon" end
        local ch = list_char(attacker_name, attacker_char) or resolve_char(attacker_name, attacker_char)
        if not ch or not ch.Parent then return false, "no_attacker" end
        local ah = ch:FindFirstChildOfClass("Humanoid")
        if not ah or ah.Health <= 0 then return false, "attacker_dead" end
        local ar = hrp(ch)
        if not ar then return false, "no_attacker_root" end
        local dist = (ar.Position - my_root.Position).Magnitude
        local reach = WEAPON_RANGE[my_weapon] or 9
        if my_weapon == "Pistol" then reach = math.min(reach, 20) end
        if dist > reach - 0.2 then return false, "out_of_range" end
        if not C.face_enemy then
            local look = my_root.CFrame.LookVector
            local dx, dz = ar.Position.X - my_root.Position.X, ar.Position.Z - my_root.Position.Z
            local d = math.sqrt(dx * dx + dz * dz)
            local dot = d > 0.01 and ((look.X * dx + look.Z * dz) / d) or 0
            if dot < 0.45 then return false, "not_facing" end
        end
        local ast = analyze_char(ch, now, false)
        if ast.blocking then return false, "attacker_blocking" end
        if ast.dodging then return false, "attacker_dodging" end
        if ast.fresh_attack and ast.attack_in and ast.attack_in < 0.70 then return false, "attacker_attacking" end
        -- retaliation guard: our own swing locks the guard until its hitEnd while a
        -- deflected attacker recovers in ~0.2-0.3s and can land the next hit inside
        -- that window (block is forbidden while attacking) -> only counter a player
        -- who is stunned or too far away to swing back before we can guard again.
        if not attacker_is_npc and ((ast.busy_until or 0) - now) < 0.95 then
            local aw = get_weapon_name(ch) or "Katana"
            local areach = WEAPON_RANGE[aw] or 9
            if dist <= areach + 4.0 then
                return false, "retaliation_risk"
            end
        end
        local hit_t = hit_time_for(my_weapon, dist)
        local contact_in = hit_t + SMART_ACTION_LATENCY + 0.02
        local vulnerable_s = hit_t + SMART_ACTION_LATENCY + 0.30
        if other_threat(attacker_name, my_char, now, vulnerable_s) then return false, "incoming_threat" end
        if guard_future_pending and guard_future_pending(now) then return false, "pending_guard" end
        local key = attacker_name or "?"
        local stored = S._counter_busy[key] or 0
        if stage == "plan" then
            S._counter_busy[key] = math.max(stored, ast.busy_until, now + 0.30)
        elseif ast.busy_until > stored then
            S._counter_busy[key] = ast.busy_until
        end
        local busy_until = math.max(S._counter_busy[key] or 0, ast.busy_until)
        local contact_at = now + contact_in
        local free_gap = contact_at - busy_until
        local safe_punish = free_gap <= 0.02
        local exh = tonumber(S.my_exhaustion) or 0
        local parry_cost = attacker_is_npc and 0 or (WEAPON_EXH_ON_PARRY[my_weapon] or 22)
        if exh + SMART_SWING_COST >= 97 then return false, "self_exhaustion" end
        if not safe_punish and not attacker_is_npc then
            local h = history_for(attacker_name or "?")
            if h.last > 0 and (now - h.last) > 15 then
                h.attempts = 0
                h.parried = 0
            end
            local recent_parry = h.last_parry > 0 and (now - h.last_parry) <= 10
            local rate = h.attempts > 0 and (h.parried / h.attempts) or 0
            if recent_parry then return false, "recent_parry" end
            if h.attempts >= 2 and rate >= 0.5 then return false, "parry_history" end
            if exh + SMART_SWING_COST + parry_cost >= 92 then return false, "parry_would_break" end
        end
        return true, nil, {
            weapon = my_weapon, hit_time = hit_t, busy_until = busy_until,
            free_gap = free_gap, safe = safe_punish, dist = dist,
        }
    end

    S._smart_plan = function(attacker_name, attacker_char, attacker_is_npc, my_char, now)
        local ok, why = evaluate(attacker_name, attacker_char, attacker_is_npc, my_char, now, "plan")
        return { ok = ok, reason = why }
    end
    S._smart_counter_gate = function(attacker_name, attacker_char, attacker_is_npc, fire_id)
        if not C.smart_counter then return true end
        if _counter_fire_time ~= fire_id then return false, "window_closed" end
        return evaluate(attacker_name, attacker_char, attacker_is_npc, LP.Character, tick(), "gate")
    end
    S._smart_note_attempt = function(attacker_name)
        if type(attacker_name) ~= "string" then return end
        local h = history_for(attacker_name)
        h.attempts += 1
        h.last = tick()
    end
    S._smart_note_parried = function(attacker_name)
        if type(attacker_name) ~= "string" then return end
        local h = history_for(attacker_name)
        h.parried += 1
        h.last = tick()
        h.last_parry = tick()
    end
end

local _key_cache = {}
local function get_track_key(ek, id)
    local sub = _key_cache[ek]
    if not sub then sub = {}; _key_cache[ek] = sub end
    local k = sub[id]
    if not k then k = ek .. "|" .. id; sub[id] = k end
    return k
end

local function _reset_guard_for_respawn()
    force_release_block()
    pcall(function()
        if G.ic and type(G.ic.IsBlockHeld) == "function" and G.ic.IsBlockHeld() == true
            and type(G.ic.SetBlockHeld) == "function" then
            G.ic.SetBlockHeld(false)
        end
    end)
    pcall(function()
        if VIM then VIM:SendMouseButtonEvent(0, 0, 1, false, game, 0) end
    end)
    G.path = nil; G.ic_owned = false; G.path_used = nil; G.path_start = 1
    G.fail_path = nil; G.fail_path_streak = 0; G.press_fail_streak = 0
    G.wc_bad_until = 0; G.press_unconfirmed_since = 0; G.hit_until = 0
    G.tap_release_at = 0; G.tap_key = nil
    G.reblock_release_at = 0; G.reblock_press_at = 0
    G.input_fail_at = 0; G.input_ok_at = 0
    G.unsheathe_try = 0
    S.tracking = {}
end


-- ================= v5.76 exact hitbox OBB geometry + live pose lock =================
-- Mirrors v7322 HitboxSystem/SweptMeleeHitbox: the weapon rig part (Katana:
-- Hitbox, Naginata: Secbox shaft in phase 1, Hitbox blade in phase 2) is swept
-- continuously between frames against the target body. Stepped profiles from
-- CombatConfig.MELEE_STEPPED_HITBOX_PROFILES, expressed from meta p1 (+X end)
-- to p2 (-X end); live probe confirmed p1 is the part +X end:
--   Katana Hitbox 4.13x0.66x0.68:    +X 30% @1.0x, 35% @1.3x, -X 35% @1.8x (Direction=+1)
--   Naginata Secbox 5.755x0.66x0.68: +X 35% @1.8x, 35% @1.3x, -X 30% @1.0x (Direction=-1)
--   Naginata Hitbox 3.38x0.66x0.68:  single box
-- WeaponData Reach rows (7-tuples t,x1,y1,z1,x2,y2,z2) are the real part
-- endpoints in attacker-root space (p1 = +X end, p2 = -X end); the live part
-- CFrame closes the residual animation/root-motion gap at runtime.
local PGEO = {}
do
    local STEP_S = 0.0085
    local HALF_Y, HALF_Z = 0.33, 0.34
    local PROFILES = {
        katana = { { 0.00, 0.30, 1.0 }, { 0.30, 0.65, 1.3 }, { 0.65, 1.00, 1.8 } },
        shaft  = { { 0.00, 0.35, 1.8 }, { 0.35, 0.70, 1.3 }, { 0.70, 1.00, 1.0 } },
        single = { { 0.00, 1.00, 1.0 } },
    }

    local function seg_at(rows, n, t)
        if t <= rows[1][1] then
            local r = rows[1]
            return r[2], r[3], r[4], r[5], r[6], r[7]
        end
        local last = rows[n]
        if t >= last[1] then
            return last[2], last[3], last[4], last[5], last[6], last[7]
        end
        for i = 1, n - 1 do
            local a, b = rows[i], rows[i + 1]
            if t >= a[1] and t <= b[1] then
                local span = b[1] - a[1]
                local u = 0
                if span > 1e-6 then u = (t - a[1]) / span end
                return a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u, a[4] + (b[4] - a[4]) * u,
                       a[5] + (b[5] - a[5]) * u, a[6] + (b[6] - a[6]) * u, a[7] + (b[7] - a[7]) * u
            end
        end
        return last[2], last[3], last[4], last[5], last[6], last[7]
    end

    local function basis_from_axis(u0x, u0y, u0z)
        local rx, ry, rz = 1, 0, 0
        if math.abs(u0x) > 0.9 then rx, ry, rz = 0, 1, 0 end
        local u1x = u0y * rz - u0z * ry
        local u1y = u0z * rx - u0x * rz
        local u1z = u0x * ry - u0y * rx
        local l = math.sqrt(u1x * u1x + u1y * u1y + u1z * u1z)
        if l < 1e-5 then u1x, u1y, u1z, l = 0, 1, 0, 1 end
        u1x, u1y, u1z = u1x / l, u1y / l, u1z / l
        local u2x = u0y * u1z - u0z * u1y
        local u2y = u0z * u1x - u0x * u1z
        local u2z = u0x * u1y - u0y * u1x
        return u1x, u1y, u1z, u2x, u2y, u2z
    end

    local function obb_hits_aabb(cx, cy, cz,
                                 u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z,
                                 e0, e1, e2, minx, maxx, miny, maxy, minz, maxz)
        local abs = math.abs
        local bx = (minx + maxx) * 0.5
        local by = (miny + maxy) * 0.5
        local bz = (minz + maxz) * 0.5
        local hx = (maxx - minx) * 0.5
        local hy = (maxy - miny) * 0.5
        local hz = (maxz - minz) * 0.5
        local tx, ty, tz = cx - bx, cy - by, cz - bz
        local a0x, a0y, a0z = abs(u0x), abs(u0y), abs(u0z)
        local a1x, a1y, a1z = abs(u1x), abs(u1y), abs(u1z)
        local a2x, a2y, a2z = abs(u2x), abs(u2y), abs(u2z)
        if abs(tx) > hx + e0 * a0x + e1 * a1x + e2 * a2x then return false end
        if abs(ty) > hy + e0 * a0y + e1 * a1y + e2 * a2y then return false end
        if abs(tz) > hz + e0 * a0z + e1 * a1z + e2 * a2z then return false end
        if abs(tx * u0x + ty * u0y + tz * u0z) > e0 + hx * a0x + hy * a0y + hz * a0z then return false end
        if abs(tx * u1x + ty * u1y + tz * u1z) > e1 + hx * a1x + hy * a1y + hz * a1z then return false end
        if abs(tx * u2x + ty * u2y + tz * u2z) > e2 + hx * a2x + hy * a2y + hz * a2z then return false end
        local p, ra, rb
        p = ty * u0z - tz * u0y
        ra = e1 * abs(u1y * u0z - u1z * u0y) + e2 * abs(u2y * u0z - u2z * u0y)
        rb = hy * a0z + hz * a0y
        if abs(p) > ra + rb + 1e-6 then return false end
        p = tz * u0x - tx * u0z
        ra = e1 * abs(u1z * u0x - u1x * u0z) + e2 * abs(u2z * u0x - u2x * u0z)
        rb = hz * a0x + hx * a0z
        if abs(p) > ra + rb + 1e-6 then return false end
        p = tx * u0y - ty * u0x
        ra = e1 * abs(u1x * u0y - u1y * u0x) + e2 * abs(u2x * u0y - u2y * u0x)
        rb = hx * a0y + hy * a0x
        if abs(p) > ra + rb + 1e-6 then return false end
        p = ty * u1z - tz * u1y
        ra = e2 * abs(u2y * u1z - u2z * u1y) + e0 * abs(u0y * u1z - u0z * u1y)
        rb = hy * a1z + hz * a1y
        if abs(p) > ra + rb + 1e-6 then return false end
        p = tz * u1x - tx * u1z
        ra = e2 * abs(u2z * u1x - u2x * u1z) + e0 * abs(u0z * u1x - u0x * u1z)
        rb = hz * a1x + hx * a1z
        if abs(p) > ra + rb + 1e-6 then return false end
        p = tx * u1y - ty * u1x
        ra = e2 * abs(u2x * u1y - u2y * u1x) + e0 * abs(u0x * u1y - u0y * u1x)
        rb = hx * a1y + hy * a1x
        if abs(p) > ra + rb + 1e-6 then return false end
        p = ty * u2z - tz * u2y
        ra = e0 * abs(u0y * u2z - u0z * u2y) + e1 * abs(u1y * u2z - u1z * u2y)
        rb = hy * a2z + hz * a2y
        if abs(p) > ra + rb + 1e-6 then return false end
        p = tz * u2x - tx * u2z
        ra = e0 * abs(u0z * u2x - u0x * u2z) + e1 * abs(u1z * u2x - u1x * u2z)
        rb = hz * a2x + hx * a2z
        if abs(p) > ra + rb + 1e-6 then return false end
        p = tx * u2y - ty * u2x
        ra = e0 * abs(u0x * u2y - u0y * u2x) + e1 * abs(u1x * u2y - u1y * u2x)
        rb = hx * a2y + hy * a2x
        if abs(p) > ra + rb + 1e-6 then return false end
        return true
    end

    function PGEO.profile(weapon, phase, two_phase)
        local lp = LIVE_PROFILES
        if weapon == "Katana" then return (lp and lp.katana) or PROFILES.katana, "Hitbox" end
        if weapon == "Naginata" then
            if two_phase then
                if phase == 1 then return (lp and lp.shaft) or PROFILES.shaft, "Secbox" end
                return PROFILES.single, "Hitbox"
            end
            return PROFILES.single, "Hitbox"
        end
        return PROFILES.single, "Hitbox"
    end

    -- earliest real-seconds offset from now at which any profile sub-box touches
    -- our body AABB, sweeping the animated part continuously
    function PGEO.contact(ctx, rows, prof, tp, spd, dt_cap, corr)
        local n = #rows
        if n == 0 or not ctx or not prof then return nil end
        if spd <= 0.05 then spd = 1 end
        local first_t = rows[1][1]
        local last_t = rows[n][1]
        if tp > last_t + 0.005 then return nil end
        local dt0 = 0
        if tp < first_t then dt0 = (first_t - tp) / spd end
        local dt1 = (last_t - tp) / spd
        if dt1 < dt0 then return nil end
        if dt_cap and dt1 > dt_cap then dt1 = dt_cap end
        if dt1 < dt0 - 1e-6 then return nil end
        local nsteps = math.ceil((dt1 - dt0) / STEP_S)
        if nsteps < 1 then nsteps = 1 end
        if nsteps > 150 then nsteps = 150 end

        local ax, ay, az = ctx.ax, ctx.ay, ctx.az
        local arx, ary, arz = ctx.arx, ctx.ary, ctx.arz
        local aux, auy, auz = ctx.aux, ctx.auy, ctx.auz
        local alx, aly, alz = ctx.alx, ctx.aly, ctx.alz
        local qx, qy, qz = ctx.qx, ctx.qy, ctx.qz
        local qrx, qry, qrz = ctx.qrx, ctx.qry, ctx.qrz
        local qux, quy, quz = ctx.qux, ctx.quy, ctx.quz
        local qlx, qly, qlz = ctx.qlx, ctx.qly, ctx.qlz
        local minx, maxx, miny, maxy, minz, maxz = ctx.minx, ctx.maxx, ctx.miny, ctx.maxy, ctx.minz, ctx.maxz
        local brad = ctx.brad
        local pad = ctx.pad or 0
        if pad ~= 0 then
            minx = minx - pad; maxx = maxx + pad
            miny = miny - pad; maxy = maxy + pad
            minz = minz - pad; maxz = maxz + pad
            brad = brad + pad * 1.75
        end
        local bcx, bcy, bcz = (minx + maxx) * 0.5, (miny + maxy) * 0.5, (minz + maxz) * 0.5
        local om = ctx.om or 0
        if om > 14 then om = 14 elseif om < -14 then om = -14 end
        local latx, latz = ctx.latx or 0, ctx.latz or 0
        local close = ctx.approach or 0
        if close < 0 then close = 0 elseif close > 40 then close = 40 end
        local lunge_d = ctx.lunge_d or 0
        local d0 = ctx.d0 or 0
        local max_close = ctx.max_close or 0
        local cdx, cdy, cdz, cyaw = 0, 0, 0, 0
        if corr then cdx, cdy, cdz, cyaw = corr[1], corr[2], corr[3], corr[4] end
        local cy, sy = 1, 0
        if cyaw ~= 0 then cy, sy = math.cos(cyaw), math.sin(cyaw) end
        local nprof = #prof

        local ri = 1
        for si = 0, nsteps do
            local dt = dt0 + (dt1 - dt0) * (si / nsteps)
            local tc = tp + dt * spd
            if tc < first_t then tc = first_t end
            if tc > last_t then tc = last_t end
            while ri < n and rows[ri + 1][1] <= tc do ri = ri + 1 end
            local r1 = rows[ri]
            local r2 = rows[ri + 1]
            local x1, y1, z1, x2, y2, z2
            if r2 and tc > r1[1] then
                local span = r2[1] - r1[1]
                local u = 0
                if span > 1e-6 then u = (tc - r1[1]) / span end
                if u > 1 then u = 1 end
                x1 = r1[2] + (r2[2] - r1[2]) * u
                y1 = r1[3] + (r2[3] - r1[3]) * u
                z1 = r1[4] + (r2[4] - r1[4]) * u
                x2 = r1[5] + (r2[5] - r1[5]) * u
                y2 = r1[6] + (r2[6] - r1[6]) * u
                z2 = r1[7] + (r2[7] - r1[7]) * u
            else
                x1, y1, z1, x2, y2, z2 = r1[2], r1[3], r1[4], r1[5], r1[6], r1[7]
            end
            if cyaw ~= 0 then
                local nx1 = x1 * cy + z1 * sy
                local nz1 = -x1 * sy + z1 * cy
                x1, z1 = nx1, nz1
                local nx2 = x2 * cy + z2 * sy
                local nz2 = -x2 * sy + z2 * cy
                x2, z2 = nx2, nz2
            end
            x1 = x1 + cdx; y1 = y1 + cdy; z1 = z1 + cdz
            x2 = x2 + cdx; y2 = y2 + cdy; z2 = z2 + cdz

            local closing = 0
            if close > 0 then
                closing = close * dt
                if lunge_d > 0 then
                    local s2 = tc
                    if s2 > lunge_d then s2 = lunge_d end
                    local lr = lunge_travel(s2, lunge_d) - d0
                    if lr < 0 then lr = 0 end
                    if closing > lr then closing = lr end
                end
            end
            if closing > max_close then closing = max_close end
            local lx, lz = latx * dt, latz * dt
            local th = om * dt
            local ct, st = 1, 0
            if th ~= 0 then ct, st = math.cos(th), math.sin(th) end

            for pi = 1, nprof do
                local pr = prof[pi]
                local fa, fb, sc = pr[1], pr[2], pr[3]
                local pax = x1 + (x2 - x1) * fa
                local pay = y1 + (y2 - y1) * fa
                local paz = z1 + (z2 - z1) * fa
                local pbx = x1 + (x2 - x1) * fb
                local pby = y1 + (y2 - y1) * fb
                local pbz = z1 + (z2 - z1) * fb
                local mx, my, mz = (pax + pbx) * 0.5, (pay + pby) * 0.5, (paz + pbz) * 0.5
                local dxl, dyl, dzl = pbx - pax, pby - pay, pbz - paz
                local slen = math.sqrt(dxl * dxl + dyl * dyl + dzl * dzl)
                if slen > 1e-4 then
                    local fw = closing - mz
                    local wcx = ax + arx * mx + aux * my + alx * fw + lx
                    local wcy = ay + ary * mx + auy * my + aly * fw
                    local wcz = az + arz * mx + auz * my + alz * fw + lz
                    local wux = arx * dxl + aux * dyl - alx * dzl
                    local wuy = ary * dxl + auy * dyl - aly * dzl
                    local wuz = arz * dxl + auz * dyl - alz * dzl
                    if th ~= 0 then
                        local rx_, rz_ = wcx - ax, wcz - az
                        wcx = ax + rx_ * ct + rz_ * st
                        wcz = az - rx_ * st + rz_ * ct
                        local ux_, uz_ = wux * ct + wuz * st, -wux * st + wuz * ct
                        wux, wuz = ux_, uz_
                    end
                    local wl = math.sqrt(wux * wux + wuy * wuy + wuz * wuz)
                    if wl > 1e-5 then
                        local inv = 1 / wl
                        wux, wuy, wuz = wux * inv, wuy * inv, wuz * inv
                        local ddx, ddy, ddz = wcx - qx, wcy - qy, wcz - qz
                        local k_cx = ddx * qrx + ddy * qry + ddz * qrz
                        local k_cy = ddx * qux + ddy * quy + ddz * quz
                        local k_cz = -(ddx * qlx + ddy * qly + ddz * qlz)
                        local e0 = slen * 0.5
                        local e1 = (LIVE_HALF and LIVE_HALF.y or HALF_Y) * sc
                        local e2 = (LIVE_HALF and LIVE_HALF.z or HALF_Z) * sc
                        local rsum = e0 + e1 + e2 + brad
                        local bdx, bdy, bdz = k_cx - bcx, k_cy - bcy, k_cz - bcz
                        if bdx * bdx + bdy * bdy + bdz * bdz <= rsum * rsum then
                            local u0x = wux * qrx + wuy * qry + wuz * qrz
                            local u0y = wux * qux + wuy * quy + wuz * quz
                            local u0z = -(wux * qlx + wuy * qly + wuz * qlz)
                            local u1x, u1y, u1z, u2x, u2y, u2z = basis_from_axis(u0x, u0y, u0z)
                            if obb_hits_aabb(k_cx, k_cy, k_cz,
                                    u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z,
                                    e0, e1, e2, minx, maxx, miny, maxy, minz, maxz) then
                                return dt
                            end
                        end
                    end
                end
            end
        end
        return nil
    end

    function PGEO.part(char, part_name, now)
        local e = PGEO.parts(char, now)
        if not e then return nil end
        if part_name == "Secbox" then return e.secbox end
        return e.hitbox
    end

    -- ground-truth check: current live part OBB (profile segments) vs body box (+pad)
    function PGEO.live_overlap(part, prof, ctx, pad)
        if not part or not part.Parent or not prof then return false end
        local ok, cf, sz = pcall(function() return part.CFrame, part.Size end)
        if not ok or not cf or not sz then return false end
        local pos = cf.Position
        local right = cf.RightVector
        local half = (tonumber(sz.X) or 0) * 0.5
        if half < 0.2 then return false end
        local p1x, p1y, p1z = pos.X + right.X * half, pos.Y + right.Y * half, pos.Z + right.Z * half
        local p2x, p2y, p2z = pos.X - right.X * half, pos.Y - right.Y * half, pos.Z - right.Z * half
        local qx, qy, qz = ctx.qx, ctx.qy, ctx.qz
        local qrx, qry, qrz = ctx.qrx, ctx.qry, ctx.qrz
        local qux, quy, quz = ctx.qux, ctx.quy, ctx.quz
        local qlx, qly, qlz = ctx.qlx, ctx.qly, ctx.qlz
        local pd = pad or 0
        local minx, maxx = ctx.minx - pd, ctx.maxx + pd
        local miny, maxy = ctx.miny - pd, ctx.maxy + pd
        local minz, maxz = ctx.minz - pd, ctx.maxz + pd
        local bcx, bcy, bcz = (minx + maxx) * 0.5, (miny + maxy) * 0.5, (minz + maxz) * 0.5
        local brad = ctx.brad + pd * 1.75
        for i = 1, #prof do
            local pr = prof[i]
            local fa, fb, sc = pr[1], pr[2], pr[3]
            local ax = p1x + (p2x - p1x) * fa
            local ay = p1y + (p2y - p1y) * fa
            local az = p1z + (p2z - p1z) * fa
            local bx = p1x + (p2x - p1x) * fb
            local by = p1y + (p2y - p1y) * fb
            local bz = p1z + (p2z - p1z) * fb
            local dx, dy, dz = bx - ax, by - ay, bz - az
            local slen = math.sqrt(dx * dx + dy * dy + dz * dz)
            if slen > 1e-4 then
                local cx, cy, cz = (ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5
                local ddx, ddy, ddz = cx - qx, cy - qy, cz - qz
                local lcx = ddx * qrx + ddy * qry + ddz * qrz
                local lcy = ddx * qux + ddy * quy + ddz * quz
                local lcz = -(ddx * qlx + ddy * qly + ddz * qlz)
                local e0 = slen * 0.5
                local e1 = (LIVE_HALF and LIVE_HALF.y or HALF_Y) * sc
                local e2 = (LIVE_HALF and LIVE_HALF.z or HALF_Z) * sc
                local rsum = e0 + e1 + e2 + brad
                local sx, sy, sz2 = lcx - bcx, lcy - bcy, lcz - bcz
                if sx * sx + sy * sy + sz2 * sz2 <= rsum * rsum then
                    local inv = 1 / slen
                    local ux, uy, uz = dx * inv, dy * inv, dz * inv
                    local u0x = ux * qrx + uy * qry + uz * qrz
                    local u0y = ux * qux + uy * quy + uz * quz
                    local u0z = -(ux * qlx + uy * qly + uz * qlz)
                    local u1x, u1y, u1z, u2x, u2y, u2z = basis_from_axis(u0x, u0y, u0z)
                    if obb_hits_aabb(lcx, lcy, lcz, u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z,
                                     e0, e1, e2, minx, maxx, miny, maxy, minz, maxz) then
                        return true
                    end
                end
            end
        end
        return false
    end

    -- cached Hitbox/Secbox part lookup on the attacker character
    function PGEO.parts(char, now)
        if not char then return nil end
        local cache = PGEO._parts
        if not cache then cache = {}; PGEO._parts = cache end
        local e = cache[char]
        if e then
            if (now - e.t) < 0.75 then
                if e.hitbox and e.hitbox.Parent then return e end
                if e.checked and not e.hitbox and (now - e.t) < 0.3 then return e end
            end
        end
        e = { t = now, checked = true }
        pcall(function()
            local weapon = nil
            for _, c in ipairs(char:GetChildren()) do
                if c:IsA("Model") and (c:GetAttribute("IsWeapon") == true or c:GetAttribute("WeaponName") ~= nil) then
                    weapon = c
                    break
                end
            end
            if not weapon then
                for _, c in ipairs(char:GetChildren()) do
                    if c:IsA("Model") then
                        for _, d in ipairs(c:GetDescendants()) do
                            if d:IsA("BasePart") and (d.Name == "Hitbox" or d.Name == "Secbox") then
                                weapon = c
                                break
                            end
                        end
                        if weapon then break end
                    end
                end
            end
            if weapon then
                e.weapon = weapon
                for _, d in ipairs(weapon:GetDescendants()) do
                    if d:IsA("BasePart") then
                        if d.Name == "Hitbox" or d:GetAttribute("IsHitbox") == true then
                            e.hitbox = e.hitbox or d
                        end
                        if d.Name == "Secbox" or d:GetAttribute("IsSecbox") == true then
                            e.secbox = e.secbox or d
                        end
                    end
                end
            end
        end)
        cache[char] = e
        return e
    end

    -- pose correction {dx,dy,dz,yaw} in attacker-local space locking metadata
    -- rows to the live animated part CFrame at the current clip time
    function PGEO.live_calib(char, part_name, rows, tp, root_cf, ckey, now)
        if not char or not rows or #rows == 0 then return nil end
        local e = PGEO.parts(char, now)
        if not e then return nil end
        local part = e.hitbox
        if part_name == "Secbox" then part = e.secbox end
        if not part or not part.Parent then return nil end
        local ok, cf, sz = pcall(function() return part.CFrame, part.Size end)
        if not ok or not cf or not sz then return nil end
        local pos = cf.Position
        local right = cf.RightVector
        local half = (tonumber(sz.X) or 0) * 0.5
        if half < 0.2 then return nil end
        -- meta p1 is the +X end of the part; p2 is the -X end (verified against live probes)
        local l1x, l1y, l1z = pos.X + right.X * half, pos.Y + right.Y * half, pos.Z + right.Z * half
        local l2x, l2y, l2z = pos.X - right.X * half, pos.Y - right.Y * half, pos.Z - right.Z * half
        local x1, y1, z1, x2, y2, z2 = seg_at(rows, #rows, tp)
        local rp = root_cf.Position
        local R, U, L = root_cf.RightVector, root_cf.UpVector, root_cf.LookVector
        local m1x = rp.X + R.X * x1 + U.X * y1 - L.X * z1
        local m1z = rp.Z + R.Z * x1 + U.Z * y1 - L.Z * z1
        local m2x = rp.X + R.X * x2 + U.X * y2 - L.X * z2
        local m2z = rp.Z + R.Z * x2 + U.Z * y2 - L.Z * z2
        local amx, amz = m2x - m1x, m2z - m1z
        local alx, alz = l2x - l1x, l2z - l1z
        local yaw = 0
        if (amx * amx + amz * amz) > 0.04 and (alx * alx + alz * alz) > 0.04 then
            yaw = math.atan2(amz * alx - amx * alz, amx * alx + amz * alz)
        end
        if yaw > 0.55 or yaw < -0.55 then return nil end
        local cy, sy = math.cos(yaw), math.sin(yaw)
        local rx1, rz1 = x1 * cy + z1 * sy, -x1 * sy + z1 * cy
        local rx2, rz2 = x2 * cy + z2 * sy, -x2 * sy + z2 * cy
        local w1x = rp.X + R.X * rx1 + U.X * y1 - L.X * rz1
        local w1y = rp.Y + R.Y * rx1 + U.Y * y1 - L.Y * rz1
        local w1z = rp.Z + R.Z * rx1 + U.Z * y1 - L.Z * rz1
        local w2x = rp.X + R.X * rx2 + U.X * y2 - L.X * rz2
        local w2y = rp.Y + R.Y * rx2 + U.Y * y2 - L.Y * rz2
        local w2z = rp.Z + R.Z * rx2 + U.Z * y2 - L.Z * rz2
        local mcx, mcy, mcz = (w1x + w2x) * 0.5, (w1y + w2y) * 0.5, (w1z + w2z) * 0.5
        local lcx, lcy, lcz = (l1x + l2x) * 0.5, (l1y + l2y) * 0.5, (l1z + l2z) * 0.5
        local ddx, ddy, ddz = lcx - mcx, lcy - mcy, lcz - mcz
        if ddx * ddx + ddy * ddy + ddz * ddz > 6.25 then return nil end
        local cdx = ddx * R.X + ddy * R.Y + ddz * R.Z
        local cdy = ddx * U.X + ddy * U.Y + ddz * U.Z
        local cdz = -(ddx * L.X + ddy * L.Y + ddz * L.Z)
        if cdx > 1.6 then cdx = 1.6 elseif cdx < -1.6 then cdx = -1.6 end
        if cdz > 1.6 then cdz = 1.6 elseif cdz < -1.6 then cdz = -1.6 end
        if cdy > 1.0 then cdy = 1.0 elseif cdy < -1.0 then cdy = -1.0 end
        local cache = PGEO._calib
        if not cache then cache = {}; PGEO._calib = cache end
        local prev = cache[ckey]
        local out = { cdx, cdy, cdz, yaw }
        if prev and now > prev.t and (now - prev.t) < 0.12 then
            local k = 0.65
            out[1] = prev.c[1] + (cdx - prev.c[1]) * k
            out[2] = prev.c[2] + (cdy - prev.c[2]) * k
            out[3] = prev.c[3] + (cdz - prev.c[3]) * k
            out[4] = prev.c[4] + (yaw - prev.c[4]) * k
        end
        cache[ckey] = { c = out, t = now }
        return out
    end
end

local function combat_tick()
    if not S.is_active() then S.running = false; return end
    local me = LP.Character
    if me and S._guard_char ~= me then
        if S._guard_char ~= nil then _reset_guard_for_respawn() end
        S._guard_char = me
    end
    if not me or not alive(me) then
        if G.down then force_release_block() end
        return
    end
    local mr = hrp(me)
    if not mr then return end
    local mp = mr.Position
    local now = tick()

    -- learn NPC/zombie impact clip time from an HP drop while their swing plays
    local mh = me:FindFirstChildOfClass("Humanoid")
    if mh then
        local hp = mh.Health
        local prev_hp = S._last_hp or hp
        if hp < prev_hp - 0.5 then
            for _, inf in pairs(S.tracking) do
                if inf.npc and inf.anim_key and inf.track
                    and (inf.marker_hit or ZOMBIE_KNOWN_HIT_TP[inf.anim_key]) then
                    local ok_tp, tp = pcall(function() return inf.track.TimePosition end)
                    if ok_tp then _npc_record_hit(inf.anim_key, tp) end
                end
            end
        end
        S._last_hp = hp
    end

    S.fn += 1
    if S.fn % 10 == 0 then
        pcall(function()
            local stats = game:GetService("Stats")
            local net = stats and stats:FindFirstChild("Network")
            local ssi = net and net:FindFirstChild("ServerStatsItem")
            local pi = ssi and ssi:FindFirstChild("Data Ping")
            local ms = pi and pi:GetValue()
            if type(ms) == "number" and ms == ms and ms > 0 and ms < 1000 then
                local ps = math.clamp(ms / 1000, 0, 0.5)
                local pk = S._ping_peak_s or ps
                local prev = S._ping_prev_s or ps
                if ps >= pk then
                    pk = ps
                elseif ps < prev - 0.004 then
                    pk = math.min(pk, ps + 0.020)
                    if pk < ps then pk = ps end
                else
                    pk = math.max(ps, pk - 0.020)
                end
                S._ping_prev_s = ps
                S._ping_s = ps
                S._ping_peak_s = pk
                S._ping_lead_s = pk
            end
        end)
    end
    refresh_combat()
    detect_arena_gui()

    local parry_ok = C.parry_on and not S.pvp_safe
    if not parry_ok and not C.dodge_on then return end

    if S.fn % 6 == 0 then
        local w = get_weapon_name(LP.Character)
        if w and w ~= S.my_weapon then
            S.my_weapon = w
            S.my_combo_next = 1
        end
        local drawn = is_weapon_drawn(LP.Character)
        if drawn and not S._was_drawn then S.my_combo_next = 1 end
        S._was_drawn = drawn
    end

    -- pistol remote windups (PistolShotWindup fires ~0.38-0.60s before the shot)
    if parry_ok then
        for char, wu in pairs(S.pistol_windups) do
            if wu.parried then continue end
            local elapsed = now - wu.time
            if elapsed > 1.5 then S.pistol_windups[char] = nil; continue end
            local er_char = char
            if not er_char or not er_char.Parent then S.pistol_windups[char] = nil; continue end
            local er = er_char:FindFirstChild("HumanoidRootPart")
            if not er then continue end
            local dist = (mp - er.Position).Magnitude
            if dist > 20 or wu.standoff then continue end
            local windup
            if wu.kind == "Aimed" then windup = 0.500
            elseif wu.kind == "Cone" or wu.kind == "ConeLeft" or wu.kind == "ConeRight" then windup = 0.4167
            else windup = 0.3833 end
            local travel = dist / PISTOL_PROJ_SPEED
            local fire_at = (windup - 0.08) + travel
            local trigger_time = fire_at - 0.09
            if wu.kind ~= "Aimed" then
                trigger_time = math.max(trigger_time, (windup - (S.feint_commit_lead or 0.18) - 0.08) + 0.005)
            end
            if elapsed < trigger_time or (now - S.last_p) < 0.10 then continue end
            smooth_face(mr, er)
            wu.parried = true
            S.last_p = now
            S.parries += 1
            guard_request_now(wu.time + fire_at + 0.12, "pistol_windup")
        end
    end

    for _, ent in ipairs(S.combat_ents) do
        local er = hrp(ent.char)
        if not er or mag(mp, er.Position) > C.scan_range then continue end
        local a = ent.anim
        if not a or not a.Parent then continue end
        local ok_tracks, tracks = pcall(a.GetPlayingAnimationTracks, a)
        if not ok_tracks or type(tracks) ~= "table" then continue end
        local ek = ent.key
        local ent_dist = mag(mp, er.Position)
        local closing_speed = update_approach(ek, ent_dist, now)
        -- feint pre-scan: feint cancels queued follow-up phases and holds an active
        -- guard only while the feint animation is visibly playing
        local _has_feint = false
        local _feint_rem = 0
        if C.anti_feint then
            for _, ft in ipairs(tracks) do
                if ft.Animation and FEINTS[ft.Animation.AnimationId] then
                    _has_feint = true
                    local fl = (type(ft.Length) == "number" and ft.Length > 0) and ft.Length or 0.30
                    local fp = (type(ft.TimePosition) == "number") and ft.TimePosition or 0
                    local fs = (type(ft.Speed) == "number" and ft.Speed > 0.05) and ft.Speed or 1
                    local frem = (fl - fp) / fs
                    if frem > _feint_rem then _feint_rem = frem end
                end
            end
        end
        if _has_feint then
            local fpref = ek .. "|"
            local fdrop = false
            for fk, fd in pairs(G.demands) do
                if fd.attack_key and tostring(fd.attack_key):sub(1, #fpref) == fpref then
                    if fd.pressed_at and fd.pressed_at > 0 and (now - fd.pressed_at) < 0.30
                        and (S.lead_bias or 0) > 0 then
                        -- a press that got baited by a feint was too early: ease positive bias back
                        S.lead_bias = math.clamp(S.lead_bias - 0.01, -0.10, 0.10)
                    end
                    G.demands[fk] = nil
                    fdrop = true
                end
            end
            for tk, tinf in pairs(S.tracking) do
                if type(tk) == "string" and tk:sub(1, #fpref) == fpref then tinf.reacted = true end
            end
            if S.pistol_windups then S.pistol_windups[ent.char] = nil end
            if S._counter_pending_p2 then S._counter_pending_p2[ent.char.Name] = nil end
            if G.down or G.blocking then
                local frem = _feint_rem + 0.10
                local fcap = G.feint_hold_grace or 0.30
                if frem > fcap then frem = fcap end
                local fkeep = now + frem
                for _, dd in pairs(G.demands) do
                    if not dd.contact and dd.win_end >= now - 0.02 then
                        local ke = dd.win_end + GUARD_TAIL
                        if ke > fkeep then fkeep = ke end
                    end
                end
                G.hold_until = fkeep
                G.feint_hold_flag = true
                G.feint_hold_at = now
            elseif fdrop and next(G.demands) == nil then
                G.hold_until = 0
                G.feint_hold_flag = false
            end
        elseif G.feint_hold_flag then
            G.feint_hold_flag = false
            G.feint_hold_at = now
            if (G.down or G.blocking) and G.hold_until > now + 0.10 then
                G.hold_until = now + 0.10
            end
        end

        -- classification: horde zombie vs other NPC vs player
        local _is_npc_char = not Players:GetPlayerFromCharacter(ent.char)
        local _is_zombie = false
        if _is_npc_char then
            local par = ent.char.Parent
            _is_zombie = (par ~= nil and par.Name == "HordeZombies")
                or (type(ent.char.Name) == "string" and ent.char.Name:match("^Zombie") ~= nil)
        end
        local _is_npc = _is_npc_char and ((_is_zombie and C.zombie_parry) or ((not _is_zombie) and C.npc_parry))
        local _entity_parry_ok = (not _is_npc_char) or _is_npc
        if _is_npc_char and C.npc_parry_dbg then
            local seen = S._npc_names_seen or {}
            S._npc_names_seen = seen
            if not seen[ent.char.Name] then
                seen[ent.char.Name] = true
                local tags = {}
                pcall(function() tags = CS:GetTags(ent.char) end)
                warn(fmt("[npc-dbg] DETECTED: '%s' parry=%s zombie=%s tags=[%s]",
                    ent.char.Name, tostring(_is_npc), tostring(_is_zombie), table.concat(tags, ", ")))
            end
        end

        for _, track in ipairs(tracks) do
            if not track.Animation then continue end
            local id = track.Animation.AnimationId
            if not id or id == "" then continue end
            local atk = ATTACKS[id]

            if not atk then
                -- NPC / zombie parry: learned hit timing (marker / HP calibration)
                if _is_npc and parry_ok and not NON_COMBAT[id] and not FEINTS[id] and not SHEATHED_ANIMS[id] then
                    local ntp = track.TimePosition
                    local nspd = track.Speed
                    local nlen = track.Length
                    local max_len = _is_zombie and 4.0 or 2.5
                    local max_dist = _is_zombie and 11 or 9
                    if nspd > 0.1 and nlen >= 0.15 and nlen < max_len and not track.Looped and ent_dist <= max_dist then
                        local nkey = get_track_key(ek, "npc|" .. id)
                        local ninf = S.tracking[nkey]
                        if ninf and ninf.track ~= track then ninf = nil end
                        if not ninf then
                            ninf = {
                                start = now, reacted = false, npc = true, track = track, max_dot = -1,
                                char = ent.char, zombie = _is_zombie, anim_key = id, prev_ntp = -1,
                            }
                            S.tracking[nkey] = ninf
                            if type(track.GetMarkerReachedSignal) == "function" then
                                pcall(function()
                                    ninf._marker_conn = track:GetMarkerReachedSignal("hitStart"):Connect(function()
                                        if ninf.track ~= track then return end
                                        ninf.marker_hit = true
                                        local mtp = track.TimePosition
                                        ninf.marker_tp = mtp
                                        if (mtp or 0) > 0.02 then _npc_marker_tp[ninf.anim_key] = mtp end
                                    end)
                                end)
                            end
                        end
                        if ninf then
                            if ninf.prev_ntp and ninf.prev_ntp >= 0 and ntp + 0.05 < ninf.prev_ntp then
                                ninf.reacted = false
                                ninf.marker_hit = false
                                ninf.marker_tp = nil
                                ninf.marker_fallback = false
                                ninf.probe_done = false
                                ninf._dbg_trig = false
                                ninf.max_dot = -1
                                ninf.start = now
                            end
                            ninf.prev_ntp = ntp
                            ninf.last_tp = ntp
                            ninf.last_seen = now
                            ninf.nlen = nlen
                            if not ninf.reacted and ninf.track == track then
                                local ndot = facing_dot(er, mp)
                                ninf.max_dot = math.max(ninf.max_dot or -1, ndot)
                                local hit_tp = ZOMBIE_KNOWN_HIT_TP[id] or _npc_hit_tp[ninf.anim_key] or _npc_marker_tp[ninf.anim_key]
                                local lead_real = math.min(PARRY_LEAD + (S._ping_s or 0), PARRY_LEAD_MAX)
                                if hit_tp then
                                    local ntrig = math.max(0.02, hit_tp - lead_real * nspd)
                                    if ntp >= ntrig and ninf.max_dot > 0.40 and facing_dot(er, mp) > 0.15
                                        and (now - S.last_p) >= PARRY_CD then
                                        smooth_face(mr, er)
                                        ninf.reacted = true
                                        S.last_p = now
                                        S.parries += 1
                                        local wstart = now + math.max(0, (hit_tp - ntp) / math.max(nspd, 0.05))
                                        guard_demand(nkey .. "|" .. tostring(ninf.start) .. "|npc",
                                            wstart - lead_real, wstart, wstart + 0.28, ent.char.Name .. "|npc",
                                            { char = ent.char, npc = true, zombie = _is_zombie, anim_id = id })
                                    end
                                    if ntp > nlen * 0.94 then ninf.reacted = true end
                                else
                                    -- no hitStart marker seen yet: wait silently (no blind probes)
                                    if ntp > nlen * 0.94 then ninf.reacted = true end
                                end
                            end
                        end
                    end
                end
                continue
            end

            -- ================= known attack: exact hitbox guard scheduler =================
            local spd = track.Speed
            if type(spd) ~= "number" or spd <= 0.05 then continue end
            local tp = track.TimePosition
            if type(tp) ~= "number" then continue end
            local key = get_track_key(ek, id)
            local info = S.tracking[key]
            local clip_last = atk.hitend or (atk.hit + 0.30)
            if atk.hit2 then
                local e2 = atk.hit2end or (atk.hit2 + 0.30)
                if e2 > clip_last then clip_last = e2 end
            end
            if info and (info.track ~= track or (info.last_tp and tp < info.last_tp - 0.12) or (now - info.start) > 3.4) then
                info = nil
            end
            if not info then
                if tp <= clip_last + 0.05 and tp >= -0.05 then
                    info = { start = now, reacted = false, spd = spd, track = track, max_dot = -1,
                             last_tp = tp, phases = {}, phase = 1, anim_id = id, char = ent.char }
                    S.tracking[key] = info
                end
            end
            if not info then continue end
            info.last_tp = tp
            info.spd = spd
            if info.reacted then continue end

            local cur_dot = facing_dot(er, mp)
            info.max_dot = math.max(info.max_dot or -1, cur_dot)
            local do_parry_ok = parry_ok and _entity_parry_ok
            if C.parry_on then smooth_face(mr, er) end

            -- feint overlay: cancel queued hits and hold the guard while the feint plays
            if _has_feint then
                info.reacted = true
                S.feints += 1
                local fkey = key .. "|" .. tostring(info.start)
                local fdrop = false
                for fk, fd in pairs(G.demands) do
                    if fd.attack_key == fkey then G.demands[fk] = nil; fdrop = true end
                end
                if fdrop then
                    if G.down or G.blocking then
                        local frem = (_feint_rem or 0) + 0.10
                        local fcap = G.feint_hold_grace or 0.30
                        if frem > fcap then frem = fcap end
                        local fkeep = now + frem
                        for _, dd in pairs(G.demands) do
                            if not dd.contact and dd.win_end >= now - 0.02 then
                                local ke = dd.win_end + GUARD_TAIL
                                if ke > fkeep then fkeep = ke end
                            end
                        end
                        G.hold_until = fkeep
                        G.feint_hold_flag = true
                        G.feint_hold_at = now
                    elseif next(G.demands) == nil then
                        G.hold_until = 0
                    end
                end
                continue
            end

            -- attacker/body motion context shared by both phases
            local approach = closing_speed or 0
            pcall(function()
                local ep = er.Position
                local dx, dz = mp.X - ep.X, mp.Z - ep.Z
                local dl = math.sqrt(dx * dx + dz * dz)
                if dl > 0.05 then
                    local ev = er.AssemblyLinearVelocity
                    local mv = mr and mr.AssemblyLinearVelocity or nil
                    if typeof(ev) == "Vector3" then
                        local vx = ev.X - (typeof(mv) == "Vector3" and mv.X or 0)
                        local vz = ev.Z - (typeof(mv) == "Vector3" and mv.Z or 0)
                        local rel = (vx * dx + vz * dz) / dl
                        if rel > approach then approach = rel end
                    end
                end
            end)
            if approach < 0 then approach = 0 elseif approach > 40 then approach = 40 end

            if S._body_frame ~= S.fn then
                S._body_frame = S.fn
                S._body_bb = nil
                S._body_root = nil
                pcall(function()
                    local mych = LP.Character
                    local myr = mych and mych:FindFirstChild("HumanoidRootPart")
                    if not myr then return end
                    local qcf = myr.CFrame
                    local qR, qU, qL = qcf.RightVector, qcf.UpVector, qcf.LookVector
                    local qp = qcf.Position
                    local minx, miny, minz = 1e9, 1e9, 1e9
                    local maxx, maxy, maxz = -1e9, -1e9, -1e9
                    local any = false
                    for _, part in ipairs(mych:GetDescendants()) do
                        if part:IsA("BasePart") and part.Name ~= "HumanoidRootPart" then
                            local par = part.Parent
                            if par == mych or (par ~= nil and par:IsA("Accessory")) then
                                local pp = part.Position
                                local dx, dy, dz = pp.X - qp.X, pp.Y - qp.Y, pp.Z - qp.Z
                                local cx = dx * qR.X + dy * qR.Y + dz * qR.Z
                                local cy = dx * qU.X + dy * qU.Y + dz * qU.Z
                                local cz = -(dx * qL.X + dy * qL.Y + dz * qL.Z)
                                local pcf = part.CFrame
                                local pR, pU, pL = pcf.RightVector, pcf.UpVector, pcf.LookVector
                                local hs = part.Size * 0.5
                                local ex = math.abs(pR:Dot(qR)) * hs.X + math.abs(pU:Dot(qR)) * hs.Y + math.abs(pL:Dot(qR)) * hs.Z
                                local ey = math.abs(pR:Dot(qU)) * hs.X + math.abs(pU:Dot(qU)) * hs.Y + math.abs(pL:Dot(qU)) * hs.Z
                                local ez = math.abs(pR:Dot(qL)) * hs.X + math.abs(pU:Dot(qL)) * hs.Y + math.abs(pL:Dot(qL)) * hs.Z
                                if cx - ex < minx then minx = cx - ex end
                                if cx + ex > maxx then maxx = cx + ex end
                                if cy - ey < miny then miny = cy - ey end
                                if cy + ey > maxy then maxy = cy + ey end
                                if cz - ez < minz then minz = cz - ez end
                                if cz + ez > maxz then maxz = cz + ez end
                                any = true
                            end
                        end
                    end
                    if any then
                        local pad = 0.06
                        local bminx, bmaxx = minx - pad, maxx + pad
                        local bminy, bmaxy = miny - pad, maxy + pad
                        local bminz, bmaxz = minz - pad, maxz + pad
                        local hx, hy, hz = (bmaxx - bminx) * 0.5, (bmaxy - bminy) * 0.5, (bmaxz - bminz) * 0.5
                        S._body_bb = { minx = bminx, maxx = bmaxx, miny = bminy, maxy = bmaxy, minz = bminz, maxz = bmaxz }
                        S._body_root = {
                            qx = qp.X, qy = qp.Y, qz = qp.Z,
                            qrx = qR.X, qry = qR.Y, qrz = qR.Z,
                            qux = qU.X, quy = qU.Y, quz = qU.Z,
                            qlx = qL.X, qly = qL.Y, qlz = qL.Z,
                            brad = math.sqrt(hx * hx + hy * hy + hz * hz),
                        }
                    end
                end)
            end

            local om_yaw, lat_x, lat_z = 0, 0, 0
            if er and er.CFrame then
                pcall(function()
                    if not S._look_prev then S._look_prev = {} end
                    local lp = S._look_prev[ent.char]
                    local lv = er.CFrame.LookVector
                    local om_s = 0
                    if lp then
                        local dtl = now - lp.t
                        if dtl > 0.004 and dtl < 0.22 then
                            local cross_y = lp.z * lv.X - lp.x * lv.Z
                            local dot_y = lp.x * lv.X + lp.z * lv.Z
                            local raw = math.atan2(cross_y, dot_y) / dtl
                            if raw > 14 then raw = 14 elseif raw < -14 then raw = -14 end
                            om_s = lp.om and (lp.om * 0.55 + raw * 0.45) or raw
                        end
                    end
                    om_yaw = om_s or 0
                    S._look_prev[ent.char] = { x = lv.X, y = lv.Y, z = lv.Z, t = now, om = om_s }
                end)
                pcall(function()
                    local ev = er.AssemblyLinearVelocity
                    local mv = mr and mr.AssemblyLinearVelocity or nil
                    if typeof(ev) == "Vector3" then
                        local rx = ev.X - (typeof(mv) == "Vector3" and mv.X or 0)
                        local rz = ev.Z - (typeof(mv) == "Vector3" and mv.Z or 0)
                        local lv2 = er.CFrame.LookVector
                        local fl = math.sqrt(lv2.X * lv2.X + lv2.Z * lv2.Z)
                        if fl > 0.01 then
                            local fx, fz = lv2.X / fl, lv2.Z / fl
                            local fwd = rx * fx + rz * fz
                            lat_x = rx - fx * fwd
                            lat_z = rz - fz * fwd
                            local lm = math.sqrt(lat_x * lat_x + lat_z * lat_z)
                            if lm > 16 then lat_x = lat_x * 16 / lm; lat_z = lat_z * 16 / lm end
                        end
                    end
                end)
            end

            local acf = er.CFrame
            local actx = nil
            if S._body_bb and S._body_root and acf then
                local aR, aU, aL = acf.RightVector, acf.UpVector, acf.LookVector
                local ap = acf.Position
                local br = S._body_root
                local bb = S._body_bb
                actx = {
                    ax = ap.X, ay = ap.Y, az = ap.Z,
                    arx = aR.X, ary = aR.Y, arz = aR.Z,
                    aux = aU.X, auy = aU.Y, auz = aU.Z,
                    alx = aL.X, aly = aL.Y, alz = aL.Z,
                    qx = br.qx, qy = br.qy, qz = br.qz,
                    qrx = br.qrx, qry = br.qry, qrz = br.qrz,
                    qux = br.qux, quy = br.quy, quz = br.quz,
                    qlx = br.qlx, qly = br.qly, qlz = br.qlz,
                    minx = bb.minx, maxx = bb.maxx,
                    miny = bb.miny, maxy = bb.maxy,
                    minz = bb.minz, maxz = bb.maxz,
                    brad = br.brad or 1.5,
                    om = om_yaw, latx = lat_x, latz = lat_z,
                    approach = approach,
                }
            end

            local nph = atk.hit2 and 2 or 1
            for phase = 1, nph do
                local ph = info.phases[phase]
                if not ph then
                    ph = { epoch = 0, pressed_epoch = nil, pressed_at = 0, gate_false_at = nil, done = false, resolved = false, dkey = nil }
                    info.phases[phase] = ph
                end
                local ws_clip = atk.hit
                local we_clip = atk.hitend or (atk.hit + 0.20)
                if phase == 2 then
                    ws_clip = atk.hit2
                    we_clip = atk.hit2end or (atk.hit2 + 0.25)
                elseif atk.hit2 then
                    we_clip = atk.hitend or (atk.hit + 0.17)
                end
                local active_phase = (not ph.done) and (not ph.resolved) and (not (info.phase == 2 and phase == 1))
                if active_phase and tp > we_clip + 0.03 then
                    ph.done = true
                    local dd = ph.dkey and G.demands[ph.dkey]
                    if dd and not dd.contact and not dd.covered then G.demands[ph.dkey] = nil end
                    active_phase = false
                end
                if active_phase then
                    local t_win_start = math.max(0, (ws_clip - tp) / spd)
                    local t_win_end = math.max(t_win_start, (we_clip - tp) / spd)
                    local curd = ph.dkey and G.demands[ph.dkey] or nil
                    if curd and curd.contact then ph.resolved = true end
                    if not ph.resolved and t_win_start <= 0.85 then
                        local gate_ok, t_contact = false, nil
                        local rows = (phase == 2 and atk.seg2) or atk.seg
                        if atk.ranged then
                            if ent_dist <= 16 then
                                gate_ok = true
                                t_contact = t_win_start
                            end
                        else
                            local lunge_d = atk.hit2end or atk.hitend or 0
                            local max_close = ent_dist - ((LUNGE_CFG and LUNGE_CFG.stop) or 4.4)
                            if max_close < 0 then max_close = 0 end
                            local d0 = 0
                            if lunge_d > 0 then
                                local tl = tp
                                if tl > lunge_d then tl = lunge_d end
                                if tl < 0 then tl = 0 end
                                d0 = lunge_travel(tl, lunge_d)
                            end
                            local far_reject = false
                            if rows and #rows > 0 then
                                local rmax = (phase == 2) and atk._rmax2 or atk._rmax
                                if rmax == nil then
                                    rmax = 0
                                    for i = 1, #rows do
                                        local rr = rows[i]
                                        local n1 = math.sqrt(rr[2] * rr[2] + rr[3] * rr[3] + rr[4] * rr[4])
                                        local n2 = math.sqrt(rr[5] * rr[5] + rr[6] * rr[6] + rr[7] * rr[7])
                                        if n1 > rmax then rmax = n1 end
                                        if n2 > rmax then rmax = n2 end
                                    end
                                    if phase == 2 then atk._rmax2 = rmax else atk._rmax = rmax end
                                end
                                local lunge_full = 0
                                if lunge_d > 0 then lunge_full = lunge_travel(lunge_d, lunge_d) end
                                if ent_dist > rmax + lunge_full + 4.0 then far_reject = true end
                            end
                            if rows and #rows > 0 and actx and not far_reject then
                                local prof, part_name = PGEO.profile(atk.weapon, phase, atk.hit2 ~= nil)
                                local corr = nil
                                local first_rt, last_rt = rows[1][1], rows[#rows][1]
                                if tp >= first_rt - 0.01 and tp <= last_rt + 0.01 and C.parry_on then
                                    local ck = key .. "|" .. tostring(info.start) .. "|" .. part_name
                                    corr = PGEO.live_calib(ent.char, part_name, rows, tp, acf, ck, now)
                                end
                                actx.d0 = d0
                                actx.lunge_d = lunge_d
                                actx.max_close = max_close
                                local dt_cap = t_win_end
                                if dt_cap > 1.10 then dt_cap = 1.10 end
                                local near_win = t_win_start <= 0.50
                                local tc = PGEO.contact(actx, rows, prof, tp, spd, dt_cap, corr)
                                if not tc and near_win then
                                    -- small safety margin for residual calibration error
                                    actx.pad = 0.22
                                    tc = PGEO.contact(actx, rows, prof, tp, spd, dt_cap, corr)
                                    actx.pad = 0
                                end
                                if not tc and near_win and (actx.om or 0) ~= 0 then
                                    -- yaw-rate fallback: a turn that eases or stops before contact
                                    local om0 = actx.om
                                    actx.om = om0 * 0.4
                                    tc = PGEO.contact(actx, rows, prof, tp, spd, dt_cap, corr)
                                    if not tc then
                                        actx.om = 0
                                        tc = PGEO.contact(actx, rows, prof, tp, spd, dt_cap, corr)
                                    end
                                    actx.om = om0
                                end
                                if tc and tc <= t_win_end + 0.05 then
                                    gate_ok = true
                                    t_contact = tc
                                end
                                -- ground-truth safety net: the live animated part is already at/near our body
                                -- emergency only: no planned press yet, or the planned contact is already due;
                                -- never override a healthy future schedule (that would press too early)
                                if (not gate_ok or (t_contact and t_contact <= 0.02)) and tp >= ws_clip - 0.02 and tp <= we_clip + 0.02 then
                                    local livep = PGEO.part(ent.char, part_name, now)
                                    if livep and PGEO.live_overlap(livep, prof, actx, 0.25) then
                                        gate_ok = true
                                        if not t_contact or t_contact > 0.01 then t_contact = 0.01 end
                                    end
                                end
                            else
                                -- geometry unavailable: reach-curve / radial fallback
                                local phase_reach = (phase == 2 and atk.reach2) or atk.reach or WEAPON_RANGE[atk.weapon] or 10
                                local lunge_cap = 0
                                if lunge_d > 0 then
                                    lunge_cap = lunge_travel(lunge_d, lunge_d) - d0
                                    if lunge_cap < 0 then lunge_cap = 0 end
                                end
                                if actx and atk.curve then
                                    local c = (phase == 2 and atk.curve2) or atk.curve
                                    local tc = contact_from_curve(ent_dist, c, atk.h or 0, tp, spd, approach, lunge_d, max_close)
                                    if tc and tc >= t_win_start - 0.03 and tc <= t_win_end + 0.03 then
                                        gate_ok = true
                                        t_contact = math.max(t_win_start, tc)
                                    end
                                end
                                if not gate_ok then
                                    local ok_r, tc_r = should_parry_attack(ent_dist, phase_reach, t_win_start, t_win_end, approach, lunge_cap)
                                    if ok_r then gate_ok = true; t_contact = tc_r end
                                end
                            end
                        end

                        if gate_ok and t_contact then
                            ph.gate_false_at = nil
                            local ping_raw = S._ping_s or 0
                            local ping_s = S._ping_lead_s or ping_raw
                            local lead_real = math.min(PARRY_LEAD + ping_s + (G.path_lead_extra or 0) + (S.lead_bias or 0), PARRY_LEAD_MAX)
                            if lead_real < 0.005 then lead_real = 0.005 end
                            local fcl = S.feint_commit_lead or 0.18
                            local feint_safe_lead = fcl - 0.015
                            if lead_real > feint_safe_lead and lead_real <= fcl + 0.045
                                and ping_raw <= feint_safe_lead - 0.02 then
                                lead_real = feint_safe_lead
                            end
                            local abs_c = now + t_contact
                            local abs_end = now + math.max(t_contact, t_win_end)
                            local action_lead = (do_parry_ok and lead_real) or DODGE_LEAD
                            local time_to_action = t_contact - action_lead
                            if C.dodge_on and C.guard_dodge and S.my_exhaustion >= C.guard_dodge_pct
                                and (now - S.last_d) >= DODGE_CD and time_to_action <= 0.02 then
                                info.reacted = true
                                S.last_d = now
                                S.dodges += 1
                                press_dodge()
                            elseif do_parry_ok then
                                if (now - (G.feint_hold_at or -10)) < 0.50 and G.down then
                                    local hold_need = now + t_win_end + GUARD_TAIL
                                    if hold_need > G.hold_until then G.hold_until = hold_need end
                                end
                                local fkey = key .. "|" .. tostring(info.start) .. "|p" .. tostring(phase)
                                local press_at = abs_c - lead_real
                                -- feint-late press: the game allows feinting until FEINT_COMMIT_LEAD
                                -- (0.18s) before the hit (phase feints on two-phase attacks until
                                -- hitStart). If waiting until the local clip passes that cutoff still
                                -- arrives before contact, delay the press so a late feint has time to
                                -- replicate and cancel it instead of baiting a whiff.
                                do
                                    local fcl = (FEINT_CFG and FEINT_CFG.commit_lead) or S.feint_commit_lead or 0.18
                                    local cutoff_clip
                                    if atk.hit2 then
                                        if phase == 2 then
                                            cutoff_clip = atk.hit2 -- phase-feint window is secEnd..hitStart
                                        else
                                            cutoff_clip = atk.hit - fcl * spd
                                        end
                                    else
                                        cutoff_clip = atk.hit - fcl * spd
                                    end
                                    if cutoff_clip and cutoff_clip > 0 then
                                        local cut_local = now + (cutoff_clip - tp) / spd
                                        local cand = cut_local + 0.02
                                        local min_arr = 0.015
                                        if cand > press_at and cand <= abs_c - ping_s - min_arr then
                                            press_at = cand
                                        elseif cand > abs_c - ping_s - min_arr and not (atk.hit2 and phase == 2) then
                                            -- cannot wait for the feint cutoff and still arrive in time
                                            -- (high RTT): press with a wider arrival margin instead so
                                            -- that even if baited, the 0.58s whiff lock ends before the
                                            -- attacker's fastest (C4) follow-up lands. Phase-2 presses stay
                                            -- natural (they need the full late tolerance under motion).
                                            local early_at = abs_c - ping_s - 0.15
                                            if early_at < press_at then press_at = early_at end
                                        end
                                    end
                                end
                                local cur2 = ph.dkey and G.demands[ph.dkey] or nil
                                if ph.pressed_epoch ~= nil and ph.pressed_at and ph.pressed_at > 0 then
                                    -- re-arm only when the armed press cannot cover the hit:
                                    -- the prediction drifted later, or the demand vanished
                                    local drift = abs_c - (ph.pressed_contact or abs_c)
                                    local lost = (cur2 == nil)
                                    if (drift > 0.045 or lost) and abs_c > now - 0.02 then
                                        if cur2 and not cur2.contact then
                                            G.demands[ph.dkey] = nil
                                        end
                                        ph.epoch = (ph.epoch or 0) + 1
                                        ph.pressed_epoch = nil
                                        ph.dkey = nil
                                        ph.pressed_contact = nil
                                        cur2 = nil
                                    end
                                end
                                if ph.pressed_epoch == nil then
                                    if now + 0.085 >= press_at then
                                        local ekey = fkey .. ((ph.epoch or 0) > 0 and ("|r" .. tostring(ph.epoch)) or "")
                                        ph.dkey = ekey
                                        local dc = guard_demand(ekey, press_at, abs_c, abs_end,
                                            fmt("%s.%s.p%d", atk.weapon, atk.name, phase), {
                                                char = ent.char, peak_dot = info.max_dot, attack_key = fkey,
                                                weapon = atk.weapon, anim_id = id, block_only = false,
                                                force_fresh = (phase == 2 or (ph.epoch or 0) > 0),
                                            })
                                        if dc and dc.covered and dc.pressed_at and dc.pressed_at > 0 then
                                            ph.pressed_epoch = ph.epoch or 0
                                            ph.pressed_at = dc.pressed_at
                                            ph.pressed_contact = abs_c
                                            S.last_p = now
                                            S.parries += 1
                                            S.last_parry_atk[ent.char.Name] = { weapon = atk.weapon, name = atk.name }
                                            if phase == nph and C.combo_predict then
                                                local ename = ent.char.Name
                                                local chain = COMBO_CHAIN[atk.weapon]
                                                local next_name = chain and chain[atk.name]
                                                S.combo_state[ename] = {
                                                    weapon = atk.weapon,
                                                    last_atk = atk.name,
                                                    time = now,
                                                    next_pred = next_name,
                                                }
                                            end
                                        end
                                    end
                                elseif cur2 then
                                    guard_demand(ph.dkey, press_at, abs_c, abs_end,
                                        fmt("%s.%s.p%d", atk.weapon, atk.name, phase), {
                                            char = ent.char, peak_dot = info.max_dot, attack_key = fkey,
                                            weapon = atk.weapon, anim_id = id, block_only = false,
                                            force_fresh = (phase == 2 or (ph.epoch or 0) > 0),
                                        })
                                end
                                if C.face_enemy and t_contact <= 1.5 then
                                    local snap_now = C.instant_face or (t_contact <= FACE_SNAP_WINDOW)
                                    if not S._face_focus or t_contact < S._face_focus.t then
                                        S._face_focus = { er = er, t = t_contact, snap = snap_now }
                                    end
                                end
                            elseif C.dodge_on and (now - S.last_d) >= DODGE_CD and time_to_action <= 0.02 then
                                info.reacted = true
                                S.last_d = now
                                S.dodges += 1
                                press_dodge()
                            end
                        else
                            local dd = ph.dkey and G.demands[ph.dkey]
                            if dd and not dd.covered and not dd.contact then
                                if not ph.gate_false_at then
                                    ph.gate_false_at = now
                                elseif now - ph.gate_false_at >= 0.05 then
                                    G.demands[ph.dkey] = nil
                                end
                            end
                        end
                    end
                end
            end
        end
    end

    if S._face_focus and parry_ok and C.face_enemy then
        local f = S._face_focus
        if f.snap or C.instant_face then snap_face(mr, f.er) else smooth_face(mr, f.er) end
    end
    guard_tick(now)

    if S.fn % 120 == 0 then
        for k, v in pairs(S.tracking) do
            if now - v.start > 3 then S.tracking[k] = nil end
        end
        for k, v in pairs(S.ent_pos) do
            if now - v.time > 2 then S.ent_pos[k] = nil; _key_cache[k] = nil end
        end
        for k, v in pairs(S.combo_state) do
            if now - v.time > 3 then S.combo_state[k] = nil end
        end
    end
end

------------ esp engine (v5.74 rewrite) ------------
local esp_root, esp_was_on, clear_esp, update_esp
do
esp_root = Instance.new("Folder")
esp_root.Name = "RE"
esp_root.Parent = gui_parent
esp_was_on = false

local function hide_esp(key)
    local d = S.esp_data[key]
    if d then
        if d.hl then pcall(function() d.hl.Enabled = false end) end
        if d.bb then pcall(function() d.bb.Enabled = false end) end
        d.hidden = true
    end
end

function clear_esp(key)
    local d = S.esp_data[key]
    if d then
        if d.hl then pcall(d.hl.Destroy, d.hl) end
        if d.bb then pcall(d.bb.Destroy, d.bb) end
        if d.anchor then pcall(d.anchor.Destroy, d.anchor) end
        S.esp_data[key] = nil
    end
end

local function show_esp(key)
    local d = S.esp_data[key]
    if d and d.hidden then
        if d.hl then pcall(function() d.hl.Enabled = true end) end
        if d.bb then pcall(function() d.bb.Enabled = true end) end
        d.hidden = false
    end
end

local function make_char_esp(char)
    local head = char:FindFirstChild("Head")
    local adornee = head or hrp(char) or char:FindFirstChildWhichIsA("BasePart")
    if not adornee then return nil end
    local hl = Instance.new("Highlight")
    hl.FillTransparency = C.hl_fill
    hl.OutlineTransparency = C.hl_outline
    hl.DepthMode = Enum.HighlightDepthMode.AlwaysOnTop
    hl.Adornee = char
    hl.Parent = esp_root

    local bb = Instance.new("BillboardGui")
    bb.Size = UDim2.new(0, 160, 0, 64)
    bb.StudsOffset = Vector3.new(0, 3.2, 0)
    bb.AlwaysOnTop = true
    bb.LightInfluence = 0
    bb.MaxDistance = C.esp_range
    bb.Adornee = adornee
    bb.Parent = esp_root

    local name_lbl = Instance.new("TextLabel")
    name_lbl.Name = "N"; name_lbl.Size = UDim2.new(1, 0, 0, 16)
    name_lbl.BackgroundTransparency = 1; name_lbl.TextColor3 = T.text
    name_lbl.TextSize = 13; name_lbl.Font = Enum.Font.GothamBold
    name_lbl.TextStrokeTransparency = 0.35; name_lbl.TextStrokeColor3 = Color3.new(0, 0, 0)
    name_lbl.Parent = bb

    local weapon_lbl = Instance.new("TextLabel")
    weapon_lbl.Name = "W"; weapon_lbl.Size = UDim2.new(1, 0, 0, 12)
    weapon_lbl.Position = UDim2.new(0, 0, 0, 16)
    weapon_lbl.BackgroundTransparency = 1; weapon_lbl.TextColor3 = T.sec
    weapon_lbl.TextSize = 10; weapon_lbl.Font = Enum.Font.Gotham
    weapon_lbl.TextStrokeTransparency = 0.45; weapon_lbl.TextStrokeColor3 = Color3.new(0, 0, 0)
    weapon_lbl.Visible = false; weapon_lbl.Parent = bb

    local hp_bg = Instance.new("Frame")
    hp_bg.Name = "HB"; hp_bg.Size = UDim2.new(0.6, 0, 0, 3); hp_bg.Position = UDim2.new(0.2, 0, 0, 31)
    hp_bg.BackgroundColor3 = Color3.fromRGB(18, 20, 28); hp_bg.BorderSizePixel = 0; hp_bg.Parent = bb
    Instance.new("UICorner", hp_bg).CornerRadius = UDim.new(0, 2)
    local hp_fill = Instance.new("Frame")
    hp_fill.Name = "F"; hp_fill.Size = UDim2.new(1, 0, 1, 0)
    hp_fill.BackgroundColor3 = T.pos; hp_fill.BorderSizePixel = 0; hp_fill.Parent = hp_bg
    Instance.new("UICorner", hp_fill).CornerRadius = UDim.new(0, 2)

    local ex_bg = Instance.new("Frame")
    ex_bg.Name = "EB"; ex_bg.Size = UDim2.new(0.6, 0, 0, 3); ex_bg.Position = UDim2.new(0.2, 0, 0, 36)
    ex_bg.BackgroundColor3 = Color3.fromRGB(18, 20, 28); ex_bg.BorderSizePixel = 0
    ex_bg.Visible = false; ex_bg.Parent = bb
    Instance.new("UICorner", ex_bg).CornerRadius = UDim.new(0, 2)
    local ex_fill = Instance.new("Frame")
    ex_fill.Name = "F"; ex_fill.Size = UDim2.new(0, 0, 1, 0)
    ex_fill.BackgroundColor3 = Color3.fromRGB(230, 170, 50); ex_fill.BorderSizePixel = 0; ex_fill.Parent = ex_bg
    Instance.new("UICorner", ex_fill).CornerRadius = UDim.new(0, 2)

    local dist_lbl = Instance.new("TextLabel")
    dist_lbl.Name = "D"; dist_lbl.Size = UDim2.new(1, 0, 0, 14); dist_lbl.Position = UDim2.new(0, 0, 0, 42)
    dist_lbl.BackgroundTransparency = 1; dist_lbl.TextColor3 = T.muted
    dist_lbl.TextSize = 11; dist_lbl.Font = Enum.Font.Gotham
    dist_lbl.TextStrokeTransparency = 0.5; dist_lbl.TextStrokeColor3 = Color3.new(0, 0, 0)
    dist_lbl.Parent = bb
    return { hl = hl, bb = bb }
end

local function make_marker_esp(part, width, height)
    local bb = Instance.new("BillboardGui")
    bb.Size = UDim2.new(0, width or 80, 0, height or 20)
    bb.StudsOffset = Vector3.new(0, 2.4, 0)
    bb.AlwaysOnTop = true; bb.LightInfluence = 0; bb.MaxDistance = C.esp_range
    bb.Adornee = part; bb.Parent = esp_root
    local lbl = Instance.new("TextLabel")
    lbl.Name = "N"; lbl.Size = UDim2.new(1, 0, 1, 0)
    lbl.BackgroundTransparency = 1; lbl.TextColor3 = C.col_frag
    lbl.TextSize = 11; lbl.Font = Enum.Font.GothamBold
    lbl.TextStrokeTransparency = 0.35; lbl.TextStrokeColor3 = Color3.new(0, 0, 0)
    lbl.Parent = bb
    return { bb = bb }
end

local function esp_scan_npcs(player_chars, me)
    S.npc_cache = {}
    local function scan(parent, depth)
        if depth > 3 then return end
        local ok, children = pcall(parent.GetChildren, parent)
        if not ok then return end
        for _, obj in ipairs(children) do
            if obj:IsA("Model") then
                local h = obj:FindFirstChildOfClass("Humanoid")
                if h then
                    if not player_chars[obj] and obj ~= me and (tonumber(h.Health) or 0) > 0 then
                        local n = obj.Name:lower()
                        if not (n:find("corpse") or n:find("dead") or n:find("body") or n:find("disruptor")) then
                            S.npc_cache[obj] = { char = obj, hum = h, kind = "npc" }
                        end
                    end
                else
                    scan(obj, depth + 1)
                end
            elseif obj:IsA("Folder") then
                scan(obj, depth + 1)
            end
        end
    end
    pcall(function() scan(workspace, 0) end)
end

function update_esp()
    if not C.esp_on then
        if esp_was_on then
            for k in pairs(S.esp_data) do hide_esp(k) end
            esp_was_on = false
        end
        return
    end
    if not esp_was_on then
        for k in pairs(S.esp_data) do show_esp(k) end
        esp_was_on = true
    end

    local me = LP.Character
    if not me then return end
    local mr = hrp(me)
    local mp = mr and mr.Position
    local valid = {}
    local plrs, player_chars = get_players_cached()
    local now_esp = tick()

    if C.esp_players then
        for _, p in ipairs(plrs) do
            if p ~= LP and p.Character then
                local h = p.Character:FindFirstChildOfClass("Humanoid")
                if h and h.Health > 0 then
                    valid[p.Character] = { char = p.Character, hum = h, kind = "player", dname = p.DisplayName }
                end
            end
        end
    end

    if C.esp_npcs then
        if now_esp - S.npc_scan_stamp > 2.0 then
            S.npc_scan_stamp = now_esp
            esp_scan_npcs(player_chars, me)
        end
        for obj, info in pairs(S.npc_cache or {}) do
            if info.hum and info.hum.Health > 0 and info.char.Parent then valid[obj] = info end
        end
    end

    if C.esp_frags then
        for inst in pairs(S.fragments) do
            if is_frag_visible(inst) then valid[inst] = { inst = inst, kind = "frag" } end
        end
    end

    if C.esp_lore then
        for key, wp in pairs(S.lore_positions) do
            local lk = "lore_" .. key
            local pos = wp.pos
            if wp.inst and is_alive(wp.inst) then
                local ok_p, p = pcall(function()
                    if wp.inst:IsA("BasePart") then return wp.inst.Position end
                    local pp = wp.inst.PrimaryPart or wp.inst:FindFirstChildWhichIsA("BasePart")
                    return pp and pp.Position
                end)
                if ok_p and p then pos = p end
            end
            if pos then
                if wp.kind == "entrance" then
                    valid[lk] = {
                        kind = "lore", lore_key = key, pos = pos, collected = false,
                        lore_kind = "entrance", is_waypoint = true,
                        entrance_name = wp.ename, entrance_area = wp.earea, entrance_note = wp.enote,
                    }
                else
                    local d = LORE_DATA[key]
                    valid[lk] = {
                        kind = "lore", lore_key = key, pos = pos,
                        collected = is_lore_collected(key),
                        lore_kind = d and d.kind or "collect",
                        is_waypoint = wp.inst == nil or not is_alive(wp.inst),
                    }
                end
            end
        end
    end

    for key, d in pairs(S.esp_data) do
        if not valid[key] then
            if d.kind == "npc" then
                if not d.gone_at then d.gone_at = now_esp end
                if now_esp - d.gone_at > 2.0 then clear_esp(key) end
            else
                clear_esp(key)
            end
        else
            d.gone_at = nil
        end
    end

    for key, info in pairs(valid) do
        local data = S.esp_data[key]
        if info.kind == "frag" then
            local part = info.inst:IsA("BasePart") and info.inst or info.inst:FindFirstChildWhichIsA("BasePart", true)
            if part then
                if not data then
                    data = make_marker_esp(part)
                    if data then data.kind = "frag"; S.esp_data[key] = data end
                end
                if data and mp then
                    local d = mag(mp, part.Position)
                    if d > C.esp_range then
                        clear_esp(key)
                    else
                        local n = data.bb:FindFirstChild("N")
                        if n then n.Text = fmt("Fragment  %dm", d); n.TextColor3 = C.col_frag end
                    end
                end
            end
        elseif info.kind == "lore" then
            if not data and mp and info.pos then
                local ok_a, anchor = pcall(function()
                    local p = Instance.new("Part")
                    p.Name = "LoreAnchor_" .. tostring(info.lore_key)
                    p.Size = Vector3.new(0.1, 0.1, 0.1)
                    p.Transparency = 1; p.CanCollide = false; p.CanQuery = false; p.Anchored = true
                    p.Position = info.pos; p.Parent = workspace.CurrentCamera
                    return p
                end)
                if ok_a and anchor then
                    data = make_marker_esp(anchor)
                    if data then data.kind = "lore"; data.anchor = anchor; data.lore_key = info.lore_key; S.esp_data[key] = data end
                end
            end
            if data and mp and info.pos then
                if data.anchor and data.anchor.Parent then pcall(function() data.anchor.Position = info.pos end) end
                local d = mag(mp, info.pos)
                if d > 1500 then
                    hide_esp(key)
                else
                    if data.hidden then show_esp(key) end
                    local n = data.bb:FindFirstChild("N")
                    if n then
                        if info.lore_kind == "entrance" then
                            local note_txt = info.entrance_note and (" | " .. info.entrance_note) or ""
                            n.Text = fmt(">> %s  %dm  [%s]%s", info.entrance_name or "Entrance", d, info.entrance_area or "?", note_txt)
                            n.TextColor3 = Color3.fromRGB(255, 200, 50)
                        else
                            local coll, total = lore_progress()
                            local name = lore_display_key(info.lore_key)
                            local kind_tag = info.lore_kind == "view" and " [doc]" or ""
                            local wp_tag = info.is_waypoint and " ~" or ""
                            if info.collected then
                                n.Text = fmt("%s  %dm  (done)%s%s [%d/%d]", name, d, kind_tag, wp_tag, coll, total)
                                n.TextColor3 = Color3.fromRGB(100, 100, 100)
                            else
                                n.Text = fmt("%s  %dm%s%s [%d/%d]", name, d, kind_tag, wp_tag, coll, total)
                                n.TextColor3 = info.lore_kind == "view" and Color3.fromRGB(100, 200, 255) or C.col_lore
                            end
                        end
                    end
                end
            end
        else
            if mp then
                local r = hrp(info.char)
                if r and mag(mp, r.Position) > C.esp_range then
                    hide_esp(key)
                    continue
                end
            end
            if data and data.hidden then show_esp(key) end
            if not data then
                data = make_char_esp(info.char)
                if data then data.kind = info.kind; S.esp_data[key] = data end
            end
            if data then
                local is_ally = is_party_member(info.char) or is_clan_member(info.char) or is_whitelisted(info.char)
                local is_arena_opp = S.in_arena and info.char ~= LP.Character
                local is_nearest_opp = S.in_arena and info.char == S.arena_opp
                local color
                if is_arena_opp then color = T.neg
                elseif is_ally then color = C.col_ally
                elseif info.kind == "player" then color = C.col_player
                else color = C.col_npc end
                data.hl.OutlineColor = color; data.hl.FillColor = color
                data.hl.FillTransparency = C.hl_fill; data.hl.OutlineTransparency = C.hl_outline

                local nl = data.bb:FindFirstChild("N")
                if nl then
                    local prefix = is_nearest_opp and "[1v1] " or ""
                    nl.Text = prefix .. (info.kind == "player" and (info.dname or info.char.Name) or info.char.Name:sub(1, 16))
                end

                local wl = data.bb:FindFirstChild("W")
                if wl then
                    if C.esp_weapon and info.kind == "player" then
                        local wname = get_weapon_name(info.char)
                        if wname then
                            local drawn = is_weapon_drawn(info.char)
                            local label = wname
                            if C.matchup_overlay and S.my_weapon ~= "?" then
                                local my_range = WEAPON_RANGE[S.my_weapon] or 10
                                local their_range = WEAPON_RANGE[wname] or 10
                                local diff = my_range - their_range
                                if diff > 0 then label = label .. fmt("  +%d range", diff)
                                elseif diff < 0 then label = label .. fmt("  %d range", diff) end
                            end
                            if C.combo_predict then
                                local cs = S.combo_state[info.char.Name]
                                if cs and cs.next_pred and (tick() - cs.time) < 2.5 then
                                    local pred_atk = ATTACK_BY_NAME[cs.weapon .. "." .. cs.next_pred]
                                    local is2p = pred_atk and pred_atk.hit2 ~= nil
                                    label = label .. (is2p and fmt("  > %s (2P)", cs.next_pred) or fmt("  > %s", cs.next_pred))
                                end
                            end
                            wl.Text = drawn and label or (label .. " (sheathed)")
                            wl.TextColor3 = drawn and Color3.fromRGB(255, 180, 80) or Color3.fromRGB(140, 140, 140)
                            wl.Visible = true
                        else
                            wl.Visible = false
                        end
                    else
                        wl.Visible = false
                    end
                end

                local hb = data.bb:FindFirstChild("HB")
                if hb then
                    hb.Visible = C.esp_hp
                    if C.esp_hp then
                        local f = hb:FindFirstChild("F")
                        if f then
                            local pct = math.clamp(info.hum.Health / info.hum.MaxHealth, 0, 1)
                            f.Size = UDim2.new(pct, 0, 1, 0)
                            f.BackgroundColor3 = hp_col(pct)
                        end
                    end
                end

                local eb = data.bb:FindFirstChild("EB")
                if eb then
                    local show_ex = C.esp_exhaustion and info.kind == "player"
                    eb.Visible = show_ex
                    if show_ex then
                        local ex_val = S.enemy_exhaustion[info.char.Name] or 0
                        local ex_pct = math.clamp(ex_val / 100, 0, 1)
                        local ef = eb:FindFirstChild("F")
                        if ef then
                            ef.Size = UDim2.new(ex_pct, 0, 1, 0)
                            if ex_pct > 0.8 then ef.BackgroundColor3 = Color3.fromRGB(230, 70, 60)
                            elseif ex_pct > 0.5 then ef.BackgroundColor3 = Color3.fromRGB(230, 140, 50)
                            else ef.BackgroundColor3 = Color3.fromRGB(230, 170, 50) end
                        end
                    end
                end

                local dl = data.bb:FindFirstChild("D")
                if dl then
                    dl.Visible = C.esp_dist and mp ~= nil
                    if C.esp_dist and mp then
                        local r = hrp(info.char)
                        if r then dl.Text = fmt("%dm", mag(mp, r.Position)) end
                    end
                end
            end
        end
    end
end
end

------------ unhook ------------
local menu_gui, menu_frame
local zone_drawings = {}
local ZONE_ARC_SEGS = 14
local ZONE_HALF_ARC = math.rad(105)  -- half of 210 degree block arc

local function unhook()
    S.running = false
    if S.cancel_counter then pcall(S.cancel_counter) end
    for _, c in pairs(S.conns) do
        if typeof(c) == "RBXScriptConnection" then pcall(c.Disconnect, c) end
    end
    S.conns = {}
    for k in pairs(S.esp_data) do
        local d = S.esp_data[k]
        if d then
            if d.hl then pcall(d.hl.Destroy, d.hl) end
            if d.bb then pcall(d.bb.Destroy, d.bb) end
        end
        S.esp_data[k] = nil
    end
    -- clear caches
    for k in pairs(weapon_cache) do weapon_cache[k] = nil end
    players_cache = { list = {}, t = 0, map = {} }
    esp_was_on = false
    pcall(function() if esp_root then esp_root:Destroy() end end)
    pcall(function() if menu_gui then menu_gui:Destroy() end end)
    pcall(function() if S.hud_gui then S.hud_gui:Destroy() end end)
    pcall(function() if S.arena_hud_gui then S.arena_hud_gui:Destroy() end end)
    -- (guard break alert removed in v5.3)
    -- clean from both possible parents
    pcall(function()
        local pg = LP:FindFirstChild("PlayerGui")
        if pg then
            local h = pg:FindFirstChild("RHud"); if h then h:Destroy() end
            local a = pg:FindFirstChild("RArenaHud"); if a then a:Destroy() end
            local g = pg:FindFirstChild("RGuardAlert"); if g then g:Destroy() end
        end
        local h2 = gui_parent:FindFirstChild("RHud"); if h2 then h2:Destroy() end
        local a2 = gui_parent:FindFirstChild("RArenaHud"); if a2 then a2:Destroy() end
        local g2 = gui_parent:FindFirstChild("RGuardAlert"); if g2 then g2:Destroy() end
    end)
    -- destroy parry zone drawings / fallback GUI lines
    for _, d in pairs(zone_drawings) do
        pcall(function() d:Remove() end)
        pcall(function() d:Destroy() end)
    end
    zone_drawings = {}
    pcall(function()
        local dz = gui_parent and gui_parent:FindFirstChild("VNY_DZ")
        if dz then dz:Destroy() end
    end)
    -- destroy parry flash gui
    pcall(function() if _flash_sg then _flash_sg:Destroy() end end)
    _flash_sg = nil; parry_flash_frame = nil
    pcall(function() UIS.MouseBehavior = Enum.MouseBehavior.LockCenter end)
    pcall(function() UIS.MouseIconEnabled = true end)
    pcall(function()
        if VIM then
            VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0)
            VIM:SendMouseButtonEvent(0, 0, 1, false, game, 0)
        end
    end)
    menu_gui = nil; menu_frame = nil; S.hud_gui = nil; S.arena_hud_gui = nil
    print("[vny] unhooked")
end

------------ ui primitives ------------
local drag_track, drag_fn

local function make_groupbox(parent, title, pos, size)
    local outer = Instance.new("Frame")
    outer.Size = size; outer.Position = pos
    outer.BackgroundColor3 = Color3.new(0,0,0); outer.BorderSizePixel = 0
    outer.Parent = parent

    local rim = Instance.new("Frame")
    rim.Size = UDim2.new(1, -2, 1, -2); rim.Position = UDim2.new(0, 1, 0, 1)
    rim.BackgroundColor3 = T.rim; rim.BorderSizePixel = 0; rim.Parent = outer

    local inner = Instance.new("Frame")
    inner.Size = UDim2.new(1, -2, 1, -2); inner.Position = UDim2.new(0, 1, 0, 1)
    inner.BackgroundColor3 = T.top; inner.BorderSizePixel = 0
    inner.ClipsDescendants = true; inner.Parent = rim
    local grad = Instance.new("UIGradient")
    grad.Color = ColorSequence.new(T.top, T.low); grad.Rotation = 90; grad.Parent = inner

    local tl = Instance.new("TextLabel")
    tl.Size = UDim2.new(0, 0, 0, 12); tl.AutomaticSize = Enum.AutomaticSize.X
    tl.Position = UDim2.new(0, 8, 0, 0)
    tl.BackgroundColor3 = T.low; tl.BorderSizePixel = 0
    tl.Text = " " .. title .. " "; tl.TextColor3 = T.muted
    tl.TextSize = 11; tl.Font = Enum.Font.GothamBold
    tl.TextStrokeColor3 = Color3.new(0,0,0); tl.TextStrokeTransparency = 0.3
    tl.Parent = inner

    local content = Instance.new("ScrollingFrame")
    content.Size = UDim2.new(1, -12, 1, -20); content.Position = UDim2.new(0, 6, 0, 16)
    content.BackgroundTransparency = 1; content.BorderSizePixel = 0
    content.ScrollBarThickness = 3
    content.ScrollBarImageColor3 = T.accent
    content.ScrollBarImageTransparency = 0.5
    content.CanvasSize = UDim2.new(0, 0, 0, 0)
    content.AutomaticCanvasSize = Enum.AutomaticSize.Y
    content.ScrollingDirection = Enum.ScrollingDirection.Y
    content.ElasticBehavior = Enum.ElasticBehavior.Never
    content.Parent = inner
    local lay = Instance.new("UIListLayout")
    lay.SortOrder = Enum.SortOrder.LayoutOrder; lay.Padding = UDim.new(0, 1)
    lay.Parent = content
    return content
end

local function make_toggle(parent, label, default, order, on_change, sub)
    local row = Instance.new("Frame")
    row.Size = UDim2.new(1, 0, 0, 22); row.BackgroundTransparency = 1
    row.LayoutOrder = order; row.Parent = parent

    local x0 = sub and 16 or 0
    if sub then
        local rail = Instance.new("Frame")
        rail.Size = UDim2.new(0, 2, 0, 14); rail.Position = UDim2.new(0, 5, 0.5, -7)
        rail.BackgroundColor3 = T.rim; rail.BorderSizePixel = 0; rail.Parent = row
        local bg = Instance.new("Frame")
        bg.Size = UDim2.new(1, 0, 1, 0); bg.BackgroundColor3 = T.top
        bg.BackgroundTransparency = 0.55; bg.BorderSizePixel = 0; bg.ZIndex = -1; bg.Parent = row
    end

    local box = Instance.new("Frame")
    box.Size = UDim2.new(0, 13, 0, 13); box.Position = UDim2.new(0, x0, 0.5, -6)
    box.BorderSizePixel = 0; box.Parent = row
    local box_s = Instance.new("UIStroke"); box_s.Color = T.rim; box_s.Thickness = 1; box_s.Parent = box
    local box_fill = Instance.new("Frame")
    box_fill.Size = UDim2.new(1, 0, 1, 0); box_fill.BorderSizePixel = 0; box_fill.Parent = box
    local box_grad = Instance.new("UIGradient"); box_grad.Rotation = 90; box_grad.Parent = box_fill

    local lbl = Instance.new("TextLabel")
    lbl.Size = UDim2.new(1, -(x0 + 20), 1, 0); lbl.Position = UDim2.new(0, x0 + 18, 0, 0)
    lbl.BackgroundTransparency = 1; lbl.Text = label
    lbl.TextColor3 = sub and T.sec or T.text; lbl.TextSize = sub and 11 or 12; lbl.Font = Enum.Font.Gotham
    lbl.TextXAlignment = Enum.TextXAlignment.Left
    lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
    lbl.Parent = row

    local enabled = default
    local function refresh()
        if enabled then
            local hi = Color3.fromRGB(
                math.floor(T.rim.R*0.35*255 + T.accent.R*0.65*255),
                math.floor(T.rim.G*0.35*255 + T.accent.G*0.65*255),
                math.floor(T.rim.B*0.35*255 + T.accent.B*0.65*255))
            local lo = Color3.fromRGB(
                math.floor(T.rim.R*0.72*255),
                math.floor(T.rim.G*0.72*255),
                math.floor(T.rim.B*0.72*255))
            box_grad.Color = ColorSequence.new(hi, lo)
        else
            local c = Color3.fromRGB(
                math.floor(T.top.R*0.45*255),
                math.floor(T.top.G*0.45*255),
                math.floor(T.top.B*0.45*255))
            box_grad.Color = ColorSequence.new(c, c)
        end
    end
    refresh()

    local btn = Instance.new("TextButton")
    btn.Size = UDim2.new(1, 0, 1, 0); btn.BackgroundTransparency = 1; btn.Text = ""
    btn.Parent = row
    btn.MouseButton1Click:Connect(function()
        enabled = not enabled; refresh()
        if on_change then on_change(enabled) end
        pcall(save_config, C)
    end)
    return row
end

local function make_slider(parent, label, min, max, step, default, order, fmt_fn, on_change, sub)
    local row = Instance.new("Frame")
    row.Size = UDim2.new(1, 0, 0, 32); row.BackgroundTransparency = 1
    row.LayoutOrder = order; row.Parent = parent

    local x0 = sub and 16 or 0
    if sub then
        local rail = Instance.new("Frame")
        rail.Size = UDim2.new(0, 2, 0, 14); rail.Position = UDim2.new(0, 5, 0.5, -7)
        rail.BackgroundColor3 = T.rim; rail.BorderSizePixel = 0; rail.Parent = row
    end
    local lbl = Instance.new("TextLabel")
    lbl.Size = UDim2.new(0.6, -x0, 0, 14); lbl.Position = UDim2.new(0, x0, 0, 0); lbl.BackgroundTransparency = 1
    lbl.Text = label; lbl.TextColor3 = T.muted; lbl.TextSize = 11
    lbl.Font = Enum.Font.Gotham; lbl.TextXAlignment = Enum.TextXAlignment.Left
    lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
    lbl.Parent = row

    local vl = Instance.new("TextLabel")
    vl.Size = UDim2.new(0.4, 0, 0, 14); vl.BackgroundTransparency = 1
    vl.TextColor3 = T.text; vl.TextSize = 11; vl.Font = Enum.Font.GothamBold
    vl.TextXAlignment = Enum.TextXAlignment.Right
    vl.TextStrokeColor3 = Color3.new(0,0,0); vl.TextStrokeTransparency = 0.3
    vl.Parent = row

    local track = Instance.new("Frame")
    track.Size = UDim2.new(1, -x0, 0, 5); track.Position = UDim2.new(0, x0, 0, 18)
    track.BackgroundColor3 = T.well; track.BorderSizePixel = 0; track.Parent = row
    local ts = Instance.new("UIStroke"); ts.Color = T.rim; ts.Thickness = 1; ts.Parent = track

    local fill = Instance.new("Frame")
    fill.BackgroundColor3 = T.rim; fill.BorderSizePixel = 0; fill.Parent = track
    local fg = Instance.new("UIGradient")
    fg.Color = ColorSequence.new(T.edge, T.rim); fg.Parent = fill

    local value = default
    local function snap(v) return math.floor(v / step + 0.5) * step end
    local function set(v)
        value = math.clamp(snap(v), min, max)
        fill.Size = UDim2.new((value - min) / (max - min), 0, 1, 0)
        vl.Text = fmt_fn and fmt_fn(value) or tostring(value)
        if on_change then on_change(value) end
    end
    local function on_input(input)
        set(min + (max-min) * math.clamp((input.Position.X - track.AbsolutePosition.X) / track.AbsoluteSize.X, 0, 1))
    end
    track.InputBegan:Connect(function(input)
        if input.UserInputType == Enum.UserInputType.MouseButton1 or
           input.UserInputType == Enum.UserInputType.Touch then
            drag_track = track; drag_fn = on_input; on_input(input)
        end
    end)
    set(default)
    return row
end

local function make_color(parent, label, default, order, on_change)
    local row = Instance.new("Frame")
    row.Size = UDim2.new(1, 0, 0, 22); row.BackgroundTransparency = 1
    row.LayoutOrder = order; row.Parent = parent

    local lbl = Instance.new("TextLabel")
    lbl.Size = UDim2.new(1, -50, 1, 0)
    lbl.BackgroundTransparency = 1; lbl.Text = label
    lbl.TextColor3 = T.muted; lbl.TextSize = 11; lbl.Font = Enum.Font.Gotham
    lbl.TextXAlignment = Enum.TextXAlignment.Left
    lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
    lbl.Parent = row

    local swatch = Instance.new("Frame")
    swatch.Size = UDim2.new(0, 14, 0, 14); swatch.Position = UDim2.new(1, -40, 0.5, -7)
    swatch.BackgroundColor3 = default; swatch.BorderSizePixel = 0; swatch.Parent = row
    local ss = Instance.new("UIStroke"); ss.Color = T.rim; ss.Thickness = 1; ss.Parent = swatch

    local name_lbl = Instance.new("TextLabel")
    name_lbl.Size = UDim2.new(0, 24, 1, 0); name_lbl.Position = UDim2.new(1, -24, 0, 0)
    name_lbl.BackgroundTransparency = 1; name_lbl.TextColor3 = T.sec
    name_lbl.TextSize = 10; name_lbl.Font = Enum.Font.Gotham
    name_lbl.TextXAlignment = Enum.TextXAlignment.Left
    name_lbl.TextStrokeColor3 = Color3.new(0,0,0); name_lbl.TextStrokeTransparency = 0.3
    name_lbl.Parent = row

    local idx = 1
    for i, p in ipairs(COLOR_PRESETS) do
        if math.abs(p[2].R - default.R) < 0.02 and math.abs(p[2].G - default.G) < 0.02 and math.abs(p[2].B - default.B) < 0.02 then
            idx = i; break
        end
    end
    name_lbl.Text = COLOR_PRESETS[idx][1]

    local btn = Instance.new("TextButton")
    btn.Size = UDim2.new(0, 40, 1, 0); btn.Position = UDim2.new(1, -40, 0, 0)
    btn.BackgroundTransparency = 1; btn.Text = ""; btn.Parent = row
    btn.MouseButton1Click:Connect(function()
        idx = idx % #COLOR_PRESETS + 1
        swatch.BackgroundColor3 = COLOR_PRESETS[idx][2]
        name_lbl.Text = COLOR_PRESETS[idx][1]
        if on_change then on_change(COLOR_PRESETS[idx][2]) end
    end)
    return row
end

local function make_button(parent, label, order, color, on_click)
    local row = Instance.new("Frame")
    row.Size = UDim2.new(1, 0, 0, 26); row.BackgroundTransparency = 1
    row.LayoutOrder = order; row.Parent = parent
    local btn = Instance.new("TextButton")
    btn.Size = UDim2.new(1, 0, 0, 22); btn.Position = UDim2.new(0, 0, 0, 2)
    btn.BackgroundColor3 = T.well; btn.BorderSizePixel = 0
    btn.Text = label; btn.TextColor3 = color or T.text
    btn.TextSize = 11; btn.Font = Enum.Font.GothamBold
    btn.TextStrokeColor3 = Color3.new(0,0,0); btn.TextStrokeTransparency = 0.3
    btn.Parent = row
    local bs = Instance.new("UIStroke"); bs.Color = T.rim; bs.Thickness = 1; bs.Parent = btn
    btn.MouseButton1Click:Connect(function() if on_click then on_click() end end)
    return row
end

local function make_keybind(parent, label, cfg_key, order)
    local row = Instance.new("Frame")
    row.Size = UDim2.new(1, 0, 0, 24); row.BackgroundTransparency = 1
    row.LayoutOrder = order; row.Parent = parent

    local lbl = Instance.new("TextLabel")
    lbl.Size = UDim2.new(0.55, 0, 1, 0)
    lbl.BackgroundTransparency = 1; lbl.Text = label
    lbl.TextColor3 = T.muted; lbl.TextSize = 11; lbl.Font = Enum.Font.Gotham
    lbl.TextXAlignment = Enum.TextXAlignment.Left
    lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
    lbl.Parent = row

    local current = C[cfg_key]
    local display = (current == "") and "[none]" or ("[" .. current .. "]")

    local btn = Instance.new("TextButton")
    btn.Size = UDim2.new(0.45, -4, 0, 20); btn.Position = UDim2.new(0.55, 2, 0.5, -10)
    btn.BackgroundColor3 = T.well; btn.BorderSizePixel = 0
    btn.Text = display
    btn.TextColor3 = (current == "") and T.sec or T.accent
    btn.TextSize = 11; btn.Font = Enum.Font.GothamBold
    btn.TextStrokeColor3 = Color3.new(0,0,0); btn.TextStrokeTransparency = 0.3
    btn.Parent = row
    local bs = Instance.new("UIStroke"); bs.Color = T.rim; bs.Thickness = 1; bs.Parent = btn

    local listening = false
    local listen_conn

    btn.MouseButton1Click:Connect(function()
        if listening then return end
        listening = true
        btn.Text = "[ ... ]"; btn.TextColor3 = T.warn

        listen_conn = UIS.InputBegan:Connect(function(input)
            local name = nil
            if input.UserInputType == Enum.UserInputType.Keyboard then
                local kn = input.KeyCode.Name
                if kn ~= "Unknown" then name = kn end
            elseif input.UserInputType == Enum.UserInputType.MouseButton2 then
                name = "MouseButton2"
            elseif input.UserInputType == Enum.UserInputType.MouseButton3 then
                name = "MouseButton3"
            end
            if name then
                -- Escape = clear keybind
                if name == "Escape" then
                    C[cfg_key] = ""
                    btn.Text = "[none]"; btn.TextColor3 = T.sec
                else
                    C[cfg_key] = name
                    btn.Text = "[" .. name .. "]"; btn.TextColor3 = T.accent
                end
                listening = false
                if listen_conn then listen_conn:Disconnect(); listen_conn = nil end
            end
        end)

        task.delay(5, function()
            if listening then
                listening = false
                local cur = C[cfg_key]
                btn.Text = (cur == "") and "[none]" or ("[" .. cur .. "]")
                btn.TextColor3 = (cur == "") and T.sec or T.accent
                if listen_conn then listen_conn:Disconnect(); listen_conn = nil end
            end
        end)
    end)
    return row
end

local function make_label(parent, text, order, color)
    local lbl = Instance.new("TextLabel")
    lbl.Size = UDim2.new(1, 0, 0, 18); lbl.BackgroundTransparency = 1
    lbl.Text = text; lbl.TextColor3 = color or T.sec
    lbl.TextSize = 10; lbl.Font = Enum.Font.Gotham
    lbl.TextXAlignment = Enum.TextXAlignment.Left
    lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
    lbl.LayoutOrder = order; lbl.Parent = parent
    return lbl
end

------------ forward declarations ------------
local build_hud  -- forward declare so menu slider callback can reference it

------------ resurgence live monitor (v5.74 rewrite) ------------
local function _res_fmt_dur(sec)
    sec = math.max(0, math.floor(sec or 0))
    local h = math.floor(sec / 3600)
    local m = math.floor((sec % 3600) / 60)
    local s = sec % 60
    if h > 0 then return string.format("%dh%02dm", h, m) end
    return string.format("%dm%02ds", m, s)
end

local function get_resurgence_lines()
    local rs = game:GetService("ReplicatedStorage")
    local cfg = nil
    pcall(function() cfg = require(rs.Shared.ResurgenceConfig) end)
    local function cv(k, d)
        local v = cfg and cfg[k]
        if v == nil then return d end
        return v
    end
    local function attr(name, default)
        local ok, v = pcall(function() return rs:GetAttribute(name) end)
        if ok and v ~= nil then return v end
        return default
    end
    local phase = tostring(attr("ResurgencePhase", "IDLE")):upper()
    local frozen = attr("ResurgenceFrozen", false) == true
    local h_state = tostring(attr("HordeState", "IDLE"))
    local h_stage = attr("HordeStage", nil)
    local h_left = (tonumber(attr("HordePhaseEndsAt", 0)) or 0) - workspace:GetServerTimeNow()
    if not cv("ENABLED", true) then
        return {"RESURGENCE: disabled (ENABLED=false)", "server config has event off"}, "OFF", T.muted
    end
    local active = phase == "COMMENCING" or phase == "INTRO" or phase == "ACTIVE"
        or phase == "COAGULATION" or phase == "ENDING"
    local lines = {}
    if active then
        local alive = S.resurgence_alive or 0
        lines[1] = "RESURGENCE: " .. phase .. " - LIVE EVENT"
        lines[2] = "alive: " .. tostring(alive) .. " | 1 life | last one standing wins"
        lines[3] = string.format("reward: %d scrap | %.1fx kill rewards", cv("REWARD_SCRAP", 15000), cv("EVENT_KILL_MULTIPLIER", 2.5))
        lines[4] = string.format("intro %ds | hard cap %ds | check %ds", cv("INTRO_DURATION", 5), cv("HARD_CAP_DURATION", 420), cv("TRIGGER_CHECK_INTERVAL", 30))
        lines[5] = "horde: " .. h_state .. (h_stage and (" / " .. tostring(h_stage)) or "")
        lines[6] = "live phase read from ReplicatedStorage.ResurgencePhase"
        return lines, "LIVE", T.neg
    end
    local uptime = workspace.DistributedGameTime or 0
    local plr_count = #game:GetService("Players"):GetPlayers()
    local min_plr = cv("MIN_PLAYERS", 8)
    local kill_req = cv("KILL_CHARGE_REQUIRED", 25)
    local kills = S.server_kills or 0
    local trig = cv("TRIGGER_CHECK_INTERVAL", 30)
    local min_life = cv("MIN_LIFETIME_KILLS", 5)
    local startup_ok, startup_maybe, time_line
    if S.last_resurgence_end then
        local since = tick() - S.last_resurgence_end
        local cd_min = cv("COOLDOWN_MIN", 28800)
        local cd_max = cv("COOLDOWN_MAX", 43200)
        startup_ok = since >= cd_min
        startup_maybe = since >= cd_min and since < cd_max
        if since < cd_min then
            time_line = "cooldown after event: " .. _res_fmt_dur(cd_min - since) .. " left (min " .. _res_fmt_dur(cd_min) .. ")"
        elseif since < cd_max then
            time_line = "cooldown window open: " .. _res_fmt_dur(since) .. " / " .. _res_fmt_dur(cd_max)
        else
            time_line = "cooldown passed: " .. _res_fmt_dur(since) .. " since event end"
        end
    else
        local s_min = cv("STARTUP_COOLDOWN_MIN", 7200)
        local s_max = cv("STARTUP_COOLDOWN_MAX", 28800)
        startup_ok = uptime >= s_min
        startup_maybe = uptime >= s_min and uptime < s_max
        if uptime < s_min then
            time_line = "server age " .. _res_fmt_dur(uptime) .. " | startup " .. _res_fmt_dur(s_min) .. "-" .. _res_fmt_dur(s_max) .. " (need " .. _res_fmt_dur(s_min - uptime) .. ")"
        elseif uptime < s_max then
            time_line = "server age " .. _res_fmt_dur(uptime) .. " | startup window " .. _res_fmt_dur(s_min) .. "-" .. _res_fmt_dur(s_max) .. " (random)"
        else
            time_line = "server age " .. _res_fmt_dur(uptime) .. " | startup " .. _res_fmt_dur(s_min) .. "-" .. _res_fmt_dur(s_max) .. " passed"
        end
    end
    local plr_ok = plr_count >= min_plr
    local kill_ok = kills >= kill_req
    lines[1] = "RESURGENCE: " .. phase .. (frozen and " - FROZEN" or " - idle")
    lines[2] = time_line
    lines[3] = string.format("players: %d/%d %s", plr_count, min_plr, plr_ok and "[OK]" or ("[need " .. (min_plr - plr_count) .. " more]"))
    lines[4] = string.format("kill charge: >=%d/%d seen %s", kills, kill_req, kill_ok and "[OK]" or ("[need >=" .. (kill_req - kills) .. " more]"))
    local horde_txt = "horde: " .. h_state
    if h_stage then horde_txt = horde_txt .. "/" .. tostring(h_stage) end
    if h_left > 0 then horde_txt = horde_txt .. " | next phase " .. _res_fmt_dur(h_left) end
    if h_state ~= "IDLE" then horde_txt = horde_txt .. " | horde kills charge" end
    lines[5] = horde_txt
    local state, color
    if frozen then
        state, color = "FROZEN", T.muted
        lines[6] = "server has ResurgenceFrozen=true - event blocked"
    elseif not startup_ok then
        state, color = "WAIT", T.warn
        lines[6] = "needs: " .. (S.last_resurgence_end
            and ("cooldown min " .. _res_fmt_dur(cv("COOLDOWN_MIN", 28800) - (tick() - S.last_resurgence_end)))
            or ("server age " .. _res_fmt_dur(cv("STARTUP_COOLDOWN_MIN", 7200) - uptime) .. " more"))
    elseif not plr_ok then
        state, color = "WAIT", T.warn
        lines[6] = "needs: " .. (min_plr - plr_count) .. " more players"
    elseif not kill_ok then
        state, color = "WAIT", T.warn
        lines[6] = "needs: >=" .. (kill_req - kills) .. " more kills (server-wide may be higher)"
    elseif startup_maybe then
        state, color = "ELIGIBLE?", T.warn
        lines[6] = "gates met; startup random roll pending - may trigger on " .. tostring(trig) .. "s checks"
    else
        state, color = "ELIGIBLE", T.pos
        lines[6] = "gates met - may trigger any moment (" .. tostring(trig) .. "s checks)"
    end
    lines[7] = "personal requirement: " .. tostring(min_life) .. "+ lifetime kills (not exposed to client)"
    return lines, state, color
end

------------ client-side extras: skins, no fall stun, faster draw (v5.74 rewrite) ------------
local _vny_extras = { skin_pick = {} }
do
    local skin_pick = _vny_extras.skin_pick

    local function live_cfg_env()
        local env = nil
        pcall(function() env = (type(getgenv) == "function" and getgenv()) or _G end)
        return env
    end
    local function publish_live_cfg()
        pcall(function()
            local env = live_cfg_env()
            if env ~= nil then rawset(env, "_vny_live_cfg", C) end
        end)
    end
    local function live_cfg()
        local env = live_cfg_env()
        local c = env and rawget(env, "_vny_live_cfg")
        if type(c) == "table" then return c end
        return C
    end

    -- wrappers from earlier executions capture their own old C table; force the
    -- old fast_draw/no_fall_stun flags off inside those upvalue tables
    local function neutralize_old_upvalues(fn)
        if type(fn) ~= "function" then return false end
        local cleaned = false
        if type(debug) == "table" and type(debug.getupvalue) == "function" then
            for i = 1, 60 do
                local ok, name, val = pcall(debug.getupvalue, fn, i)
                if not ok or name == nil then break end
                if type(val) == "table" and type(val.fast_draw) == "boolean" then
                    pcall(function() val.fast_draw = false; val.no_fall_stun = false end)
                    cleaned = true
                end
            end
        elseif type(debug) == "table" and type(debug.getupvalues) == "function" then
            local ok, ups = pcall(debug.getupvalues, fn)
            if ok and type(ups) == "table" then
                for _, val in pairs(ups) do
                    if type(val) == "table" and type(val.fast_draw) == "boolean" then
                        pcall(function() val.fast_draw = false; val.no_fall_stun = false end)
                        cleaned = true
                    end
                end
            end
        end
        return cleaned
    end

    local function install_module_wrappers()
        pcall(function()
            local ctrl = LP:WaitForChild("PlayerScripts", 8):WaitForChild("Controllers", 8)
            local Stun = require(ctrl:WaitForChild("StunController", 8))
            if Stun and not Stun._vny_v2 then
                Stun._vny_wrap = true
                local orig_apply = Stun.ApplyStun
                neutralize_old_upvalues(orig_apply)
                Stun.ApplyStun = function(kind, ...)
                    if live_cfg().no_fall_stun and type(kind) == "string" and kind:lower() == "fall" then return end
                    return orig_apply(kind, ...)
                end
                local orig_sync = Stun.SyncServerDeadline
                neutralize_old_upvalues(orig_sync)
                Stun.SyncServerDeadline = function(kind, ...)
                    if live_cfg().no_fall_stun and type(kind) == "string" and kind:lower() == "fall" then return end
                    return orig_sync(kind, ...)
                end
                Stun._vny_v2 = true
            end
            local Fall = require(ctrl:WaitForChild("FallController", 8))
            if Fall and not Fall._vny_v2 then
                Fall._vny_wrap = true
                local orig_fapply = Fall.ApplyStun
                if orig_fapply then
                    neutralize_old_upvalues(orig_fapply)
                    Fall.ApplyStun = function(...)
                        if live_cfg().no_fall_stun then return end
                        return orig_fapply(...)
                    end
                end
                Fall._vny_v2 = true
            end
        end)
        pcall(function()
            local shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared", 5)
            local cr_mod = shared and shared:WaitForChild("CombatRecovery", 5)
            local CR = cr_mod and require(cr_mod)
            if CR and not CR._vny_v2 then
                CR._vny_wrap = true
                local orig_begin = CR.Begin
                neutralize_old_upvalues(orig_begin)
                CR.Begin = function(store, name, opts)
                    if live_cfg().fast_draw and name == "DRAW_ENDLAG" then
                        local now = workspace:GetServerTimeNow()
                        return { attack = now, block = now, dodge = now }
                    end
                    return orig_begin(store, name, opts)
                end
                CR._vny_v2 = true
            end
        end)
    end

    local anim_ids_cache = nil
    local function tick_fast_draw()
        local ch = LP.Character
        if not ch then return end
        local w = get_weapon_name(ch)
        if not w or w == "?" then return end
        local ids = anim_ids_cache
        if not ids then
            pcall(function() ids = require(game:GetService("ReplicatedStorage").Shared.AnimationIds) end)
            anim_ids_cache = ids
        end
        if not ids then return end
        local aid = nil
        pcall(function() aid = ids.GetWeaponAnimation(w, "Unsheathe") end)
        if not aid then return end
        local hum = ch:FindFirstChildOfClass("Humanoid")
        local anim = hum and hum:FindFirstChildOfClass("Animator")
        if not anim then return end
        local ok, trs = pcall(anim.GetPlayingAnimationTracks, anim)
        if not ok or type(trs) ~= "table" then return end
        for _, tr in ipairs(trs) do
            if tr.Animation and tr.Animation.AnimationId == aid then
                if C.fast_draw then
                    if tr.Speed < 2.5 then pcall(function() tr:AdjustSpeed(2.5) end) end
                elseif tr.Speed > 1.01 then
                    pcall(function() tr:AdjustSpeed(1) end)
                end
            end
        end
    end

    local function tick_skin()
        local ch = LP.Character
        if not ch then return end
        local rig = nil
        for _, c in ipairs(ch:GetChildren()) do
            if c:IsA("Model") and c:GetAttribute("IsWeapon") then rig = c; break end
        end
        if not rig then return end
        local w = rig:GetAttribute("WeaponName")
        if not w then return end
        local want = skin_pick[w] or "default"
        local cur = rig:GetAttribute("SkinName") or "default"
        if want == cur then return end
        local ok_wrm, wrm = pcall(function()
            return require(game:GetService("ReplicatedStorage").Shared.WeaponRigManager)
        end)
        if not ok_wrm or not wrm then return end
        local tmpl = nil
        pcall(function()
            if want ~= "default" then tmpl = wrm.GetSkinRigTemplate(w, want) else tmpl = wrm.GetWeaponRigTemplate(w) end
        end)
        if not tmpl then skin_pick[w] = nil; return end
        local ok_apply = pcall(function()
            rig:Destroy()
            wrm.EquipWeapon(ch, w, want)
        end)
        if not ok_apply then skin_pick[w] = nil end
    end

    local SKIN_WEAPON_ORDER = { "Katana", "Naginata", "Pistol" }
    local PISTOL_DISPLAY = "pistol (devs add it back!!!)"

    local function get_available_skins()
        local out = {}
        pcall(function()
            local rs = game:GetService("ReplicatedStorage")
            local weapons = rs:FindFirstChild("Weapons")
            local skins = weapons and weapons:FindFirstChild("Skins")
            if not skins then return end
            for _, wf in ipairs(skins:GetChildren()) do
                if wf:IsA("Folder") then
                    local list = {}
                    for _, rig in ipairs(wf:GetChildren()) do
                        if rig:IsA("Model") and type(rig.Name) == "string" and rig.Name:match("Rig$") then
                            list[#list + 1] = (rig.Name:gsub("Rig$", ""))
                        end
                    end
                    if #list > 0 then
                        table.sort(list)
                        out[#out + 1] = { weapon = wf.Name, skins = list }
                    end
                end
            end
            table.sort(out, function(a, b) return a.weapon < b.weapon end)
        end)
        return out
    end
    _vny_extras.get_available_skins = get_available_skins

    local function get_skin_catalog()
        local out = {}
        local rs = game:GetService("ReplicatedStorage")
        local rigs_root = nil
        pcall(function()
            local wroot = rs:WaitForChild("Weapons", 5)
            if wroot then rigs_root = wroot:FindFirstChild("Skins") end
        end)
        local function has_rig(weapon, skin)
            if skin == "default" then return true end
            if not rigs_root then return false end
            local f = rigs_root:FindFirstChild(weapon)
            return f ~= nil and f:FindFirstChild(tostring(skin) .. "Rig") ~= nil
        end
        local ok_wd, WD = pcall(function()
            local wdm = rs:WaitForChild("WeaponData", 5)
            return wdm and require(wdm)
        end)
        for _, w in ipairs(SKIN_WEAPON_ORDER) do
            local wd = nil
            if ok_wd and WD and WD.GetWeapon then pcall(function() wd = WD.GetWeapon(w) end) end
            local skins = {}
            if wd and type(wd.Skins) == "table" then
                for sk, info in pairs(wd.Skins) do
                    if has_rig(w, sk) then
                        skins[#skins + 1] = {
                            id = sk,
                            name = tostring(info.DisplayName or sk),
                            image = tostring(info.Image or ""),
                        }
                    end
                end
            end
            if #skins == 0 and w == "Pistol" then
                skins[1] = { id = "default", name = "Default", image = "" }
            end
            table.sort(skins, function(a, b)
                if a.id == "default" then return true end
                if b.id == "default" then return false end
                return a.name < b.name
            end)
            if #skins > 0 then
                local display = (w == "Pistol") and PISTOL_DISPLAY or tostring((wd and wd.Name) or w)
                out[#out + 1] = { weapon = w, display = display, skins = skins }
            end
        end
        return out
    end
    _vny_extras.get_skin_catalog = get_skin_catalog

    function _vny_extras.build_skin_accordion(parent, order_start, big)
        local catalog = get_skin_catalog()
        local spick = _vny_extras.skin_pick
        local order = order_start or 100
        local headers = {}
        local head_h = big and 42 or 24
        local row_h = big and 48 or 34
        local img_sz = big and 36 or 28
        local function selected_skin(entry)
            local cur = spick[entry.weapon] or "default"
            for _, sk in ipairs(entry.skins) do
                if sk.id == cur then return sk end
            end
            return entry.skins[1]
        end
        local function refresh_headers()
            for _, h in ipairs(headers) do h.sel_lbl.Text = selected_skin(h.entry).name end
        end
        local function refresh_rows(entry, rows)
            local cur = spick[entry.weapon] or "default"
            for _, r in ipairs(rows) do
                local sel = (r.skin.id == cur)
                r.frame.BackgroundColor3 = T.well
                r.frame.BackgroundTransparency = sel and 0.45 or 0.82
                r.stroke.Color = T.pos
                r.stroke.Transparency = sel and 0.1 or 1
                r.name.TextColor3 = sel and T.pos or T.sec
            end
        end
        for _, entry in ipairs(catalog) do
            local hrow = Instance.new("Frame")
            hrow.Size = UDim2.new(1, -6, 0, head_h)
            hrow.Position = UDim2.new(0, 3, 0, 0)
            hrow.BackgroundColor3 = T.low
            hrow.BackgroundTransparency = 0.35
            hrow.BorderSizePixel = 0
            hrow.LayoutOrder = order; order = order + 1
            hrow.Parent = parent
            Instance.new("UICorner", hrow).CornerRadius = UDim.new(0, 4)
            local arrow = Instance.new("TextLabel")
            arrow.Size = UDim2.new(0, 20, 1, 0); arrow.Position = UDim2.new(0, 4, 0, 0)
            arrow.BackgroundTransparency = 1; arrow.Text = ">"; arrow.TextColor3 = T.muted
            arrow.TextSize = big and 14 or 11; arrow.Font = Enum.Font.Gotham
            arrow.TextXAlignment = Enum.TextXAlignment.Center; arrow.Parent = hrow
            local wlbl = Instance.new("TextLabel")
            wlbl.Size = UDim2.new(1, -120, 1, 0); wlbl.Position = UDim2.new(0, 24, 0, 0)
            wlbl.BackgroundTransparency = 1; wlbl.Text = entry.display; wlbl.TextColor3 = T.text
            wlbl.TextSize = big and 13 or 12; wlbl.Font = Enum.Font.Gotham
            wlbl.TextXAlignment = Enum.TextXAlignment.Left; wlbl.Parent = hrow
            local sel_lbl = Instance.new("TextLabel")
            sel_lbl.Size = UDim2.new(0, 92, 1, 0); sel_lbl.Position = UDim2.new(1, -96, 0, 0)
            sel_lbl.BackgroundTransparency = 1; sel_lbl.Text = ""; sel_lbl.TextColor3 = T.muted
            sel_lbl.TextSize = big and 11 or 9; sel_lbl.Font = Enum.Font.Gotham
            sel_lbl.TextXAlignment = Enum.TextXAlignment.Right; sel_lbl.Parent = hrow
            local hbtn = Instance.new("TextButton")
            hbtn.Size = UDim2.new(1, 0, 1, 0); hbtn.BackgroundTransparency = 1; hbtn.Text = ""; hbtn.Parent = hrow

            local panel_h = #entry.skins * row_h + (#entry.skins - 1) * 2 + 6
            local panel = Instance.new("Frame")
            panel.Size = UDim2.new(1, -12, 0, panel_h)
            panel.Position = UDim2.new(0, 6, 0, 0)
            panel.BackgroundColor3 = T.well; panel.BackgroundTransparency = 0.65
            panel.BorderSizePixel = 0; panel.LayoutOrder = order; order = order + 1
            panel.Parent = parent; panel.Visible = false
            Instance.new("UICorner", panel).CornerRadius = UDim.new(0, 4)
            local pl = Instance.new("UIListLayout")
            pl.SortOrder = Enum.SortOrder.LayoutOrder; pl.Padding = UDim.new(0, 2); pl.Parent = panel
            local pad = Instance.new("UIPadding")
            pad.PaddingLeft = UDim.new(0, 4); pad.PaddingRight = UDim.new(0, 4)
            pad.PaddingTop = UDim.new(0, 4); pad.PaddingBottom = UDim.new(0, 4); pad.Parent = panel

            local rows = {}
            for si, sk in ipairs(entry.skins) do
                local row = Instance.new("Frame")
                row.Size = UDim2.new(1, 0, 0, row_h)
                row.LayoutOrder = si; row.BackgroundColor3 = T.well; row.BackgroundTransparency = 0.82
                row.BorderSizePixel = 0; row.Parent = panel
                Instance.new("UICorner", row).CornerRadius = UDim.new(0, 3)
                local rs = Instance.new("UIStroke"); rs.Color = T.pos; rs.Thickness = 1; rs.Transparency = 1; rs.Parent = row
                local img = Instance.new("ImageLabel")
                img.Size = UDim2.new(0, img_sz, 0, img_sz)
                img.Position = UDim2.new(0, 4, 0.5, -img_sz / 2)
                img.BackgroundColor3 = T.low; img.BackgroundTransparency = 0.2; img.BorderSizePixel = 0
                img.ScaleType = Enum.ScaleType.Fit
                img.Image = sk.image
                img.Parent = row
                Instance.new("UICorner", img).CornerRadius = UDim.new(0, 3)
                local nm = Instance.new("TextLabel")
                nm.Size = UDim2.new(1, -(img_sz + 16), 1, 0); nm.Position = UDim2.new(0, img_sz + 12, 0, 0)
                nm.BackgroundTransparency = 1; nm.Text = sk.name; nm.TextColor3 = T.sec
                nm.TextSize = big and 13 or 11; nm.Font = Enum.Font.Gotham
                nm.TextXAlignment = Enum.TextXAlignment.Left; nm.TextTruncate = Enum.TextTruncate.AtEnd
                nm.Parent = row
                local rbtn = Instance.new("TextButton")
                rbtn.Size = UDim2.new(1, 0, 1, 0); rbtn.BackgroundTransparency = 1; rbtn.Text = ""; rbtn.Parent = row
                rows[#rows + 1] = { frame = row, stroke = rs, skin = sk, name = nm }
                rbtn.MouseButton1Click:Connect(function()
                    spick[entry.weapon] = (sk.id ~= "default") and sk.id or nil
                    C.skin_changer = true
                    refresh_rows(entry, rows)
                    refresh_headers()
                end)
            end
            refresh_rows(entry, rows)
            headers[#headers + 1] = { entry = entry, panel = panel, arrow = arrow, sel_lbl = sel_lbl }
            hbtn.MouseButton1Click:Connect(function()
                local open = not panel.Visible
                for _, other in ipairs(headers) do
                    other.panel.Visible = false
                    other.arrow.Text = ">"
                end
                if open then panel.Visible = true; arrow.Text = "v" end
            end)
        end
        refresh_headers()
        if #catalog == 0 then
            local lbl = Instance.new("TextLabel")
            lbl.Size = UDim2.new(1, -8, 0, 20); lbl.BackgroundTransparency = 1
            lbl.Text = "no skin rigs found"; lbl.TextColor3 = T.muted; lbl.TextSize = 11
            lbl.Font = Enum.Font.Gotham; lbl.LayoutOrder = order; lbl.Parent = parent
        end
        return #catalog
    end

    task.spawn(function()
        publish_live_cfg()
        install_module_wrappers()
    end)
    task.spawn(function()
        while S.running do
            publish_live_cfg()
            pcall(function()
                if C.skin_changer then
                    tick_skin()
                elseif _vny_extras.skin_restore then
                    _vny_extras.skin_restore = false
                    tick_skin()
                end
                if C.fast_draw then
                    _vny_extras.fast_draw_touched = true
                    tick_fast_draw()
                elseif _vny_extras.fast_draw_touched then
                    tick_fast_draw()
                    _vny_extras.fast_draw_touched = false
                end
            end)
            task.wait(0.08)
        end
    end)
end

------------ menu builder (landscape 4-tab) ------------
local function build_menu()
    local old = gui_parent:FindFirstChild("RMenu")
    if old then old:Destroy() end

    local gui = Instance.new("ScreenGui")
    gui.Name = "RMenu"; gui.ResetOnSpawn = false
    gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
    gui.DisplayOrder = 999; gui.Parent = gui_parent
    menu_gui = gui

    local W, H = 600, 396
    local border = Instance.new("Frame")
    border.Size = UDim2.new(0, W, 0, H)
    border.Position = UDim2.new(0.5, -W/2, 0.5, -H/2)
    border.BackgroundColor3 = Color3.fromRGB(150, 150, 150)
    border.BorderSizePixel = 0; border.Visible = false
    border.Parent = gui
    menu_frame = border

    local rim_band = Instance.new("Frame")
    rim_band.Size = UDim2.new(1, -2, 1, -2); rim_band.Position = UDim2.new(0, 1, 0, 1)
    rim_band.BackgroundColor3 = T.rim; rim_band.BorderSizePixel = 0; rim_band.Parent = border

    local fade_line = Instance.new("Frame")
    fade_line.Size = UDim2.new(1, -10, 1, -10); fade_line.Position = UDim2.new(0, 5, 0, 5)
    fade_line.BackgroundColor3 = T.edge; fade_line.BorderSizePixel = 0; fade_line.Parent = rim_band

    local win = Instance.new("Frame")
    win.Size = UDim2.new(1, -2, 1, -2); win.Position = UDim2.new(0, 1, 0, 1)
    win.BackgroundColor3 = T.window; win.BorderSizePixel = 0
    win.ClipsDescendants = true; win.Parent = fade_line

    -- title bar (VNY branding + drag handle)
    local title_h = 26
    local title_bar = Instance.new("Frame")
    title_bar.Size = UDim2.new(1, 0, 0, title_h)
    title_bar.BackgroundColor3 = T.top
    title_bar.BorderSizePixel = 0; title_bar.Parent = win

    -- logo icon (loaded from embedded PNG)
    local logo_offset = 10
    if VNY_LOGO_ASSET then
        local logo_img = Instance.new("ImageLabel")
        logo_img.Size = UDim2.new(0, 22, 0, 18)
        logo_img.Position = UDim2.new(0, 8, 0.5, -9)
        logo_img.BackgroundTransparency = 1
        logo_img.Image = VNY_LOGO_ASSET
        logo_img.ScaleType = Enum.ScaleType.Fit
        logo_img.Parent = title_bar
        logo_offset = 34  -- shift text right to make room
    end

    local vny_mark = Instance.new("TextLabel")
    vny_mark.Size = UDim2.new(0, 36, 1, 0)
    vny_mark.Position = UDim2.new(0, logo_offset, 0, 0)
    vny_mark.BackgroundTransparency = 1
    vny_mark.Text = "VNY"; vny_mark.TextColor3 = T.text
    vny_mark.TextSize = 13; vny_mark.Font = Enum.Font.GothamBlack
    vny_mark.TextXAlignment = Enum.TextXAlignment.Left
    vny_mark.TextStrokeColor3 = Color3.new(0, 0, 0)
    vny_mark.TextStrokeTransparency = 0.2; vny_mark.Parent = title_bar

    local brand_sep = Instance.new("TextLabel")
    brand_sep.Size = UDim2.new(0, 10, 1, 0)
    brand_sep.Position = UDim2.new(0, logo_offset + 36, 0, 0)
    brand_sep.BackgroundTransparency = 1
    brand_sep.Text = "//"; brand_sep.TextColor3 = T.rim
    brand_sep.TextSize = 11; brand_sep.Font = Enum.Font.GothamBold
    brand_sep.TextXAlignment = Enum.TextXAlignment.Left
    brand_sep.TextStrokeColor3 = Color3.new(0, 0, 0)
    brand_sep.TextStrokeTransparency = 0.3; brand_sep.Parent = title_bar

    local brand_name = Instance.new("TextLabel")
    brand_name.Size = UDim2.new(0, 60, 1, 0)
    brand_name.Position = UDim2.new(0, logo_offset + 50, 0, 0)
    brand_name.BackgroundTransparency = 1
    brand_name.Text = "remnant"; brand_name.TextColor3 = T.sec
    brand_name.TextSize = 11; brand_name.Font = Enum.Font.Gotham
    brand_name.TextXAlignment = Enum.TextXAlignment.Left
    brand_name.TextStrokeColor3 = Color3.new(0, 0, 0)
    brand_name.TextStrokeTransparency = 0.3; brand_name.Parent = title_bar

    local title_sep = Instance.new("Frame")
    title_sep.Size = UDim2.new(1, 0, 0, 1)
    title_sep.Position = UDim2.new(0, 0, 1, -1)
    title_sep.BackgroundColor3 = T.rim; title_sep.BorderSizePixel = 0
    title_sep.Parent = title_bar

    local tab_h = 28
    local tab_bar = Instance.new("Frame")
    tab_bar.Size = UDim2.new(1, 0, 0, tab_h)
    tab_bar.Position = UDim2.new(0, 0, 0, title_h)
    tab_bar.BackgroundColor3 = T.top
    tab_bar.BorderSizePixel = 0; tab_bar.Parent = win
    local tg = Instance.new("UIGradient")
    tg.Color = ColorSequence.new(T.top, T.low); tg.Rotation = 90; tg.Parent = tab_bar

    Instance.new("Frame", tab_bar).Size = UDim2.new(1, 0, 0, 1)
    local btm = tab_bar:GetChildren()[#tab_bar:GetChildren()]
    btm.Position = UDim2.new(0, 0, 1, -1); btm.BackgroundColor3 = Color3.new(0, 0, 0); btm.BorderSizePixel = 0
    local trl = Instance.new("Frame")
    trl.Size = UDim2.new(1, 0, 0, 1); trl.Position = UDim2.new(0, 0, 1, -2)
    trl.BackgroundColor3 = T.rim; trl.BorderSizePixel = 0; trl.Parent = tab_bar

    local tab_names = { "combat", "visual", "skins", "misc", "keybinds", "config" }
    local btns, pages, inds = {}, {}, {}

    for i, name in ipairs(tab_names) do
        local b = Instance.new("TextButton")
        b.Size = UDim2.new(1/#tab_names, 0, 1, -2); b.Position = UDim2.new((i-1)/#tab_names, 0, 0, 0)
        b.BackgroundTransparency = 1; b.Text = name; b.TextSize = 11
        b.Font = i==1 and Enum.Font.GothamBold or Enum.Font.Gotham
        b.TextColor3 = i==1 and T.text or T.muted
        b.TextStrokeColor3 = Color3.new(0,0,0); b.TextStrokeTransparency = 0.3
        b.Parent = tab_bar; btns[i] = b

        local ind = Instance.new("Frame")
        ind.Size = UDim2.new(0.5, 0, 0, 2); ind.Position = UDim2.new(0.25, 0, 1, -2)
        ind.BackgroundColor3 = T.accent; ind.BorderSizePixel = 0
        ind.Visible = i==1; ind.Parent = b; inds[i] = ind

        local pg = Instance.new("Frame")
        pg.Size = UDim2.new(1, -12, 1, -(title_h + tab_h + 28)); pg.Position = UDim2.new(0, 6, 0, title_h + tab_h + 2)
        pg.BackgroundTransparency = 1
        pg.Visible = i==1; pg.Parent = win; pages[i] = pg

        b.MouseButton1Click:Connect(function()
            for j = 1, #tab_names do
                btns[j].TextColor3 = j==i and T.text or T.muted
                btns[j].Font = j==i and Enum.Font.GothamBold or Enum.Font.Gotham
                inds[j].Visible = j==i; pages[j].Visible = j==i
            end
        end)
    end

    -- status bar
    local sb = Instance.new("Frame")
    sb.Size = UDim2.new(1, 0, 0, 22); sb.Position = UDim2.new(0, 0, 1, -22)
    sb.BackgroundColor3 = Color3.new(0,0,0); sb.BackgroundTransparency = 0.4
    sb.BorderSizePixel = 0; sb.Parent = win
    local st = Instance.new("TextLabel")
    st.Name = "S"; st.Size = UDim2.new(1, -12, 1, 0)
    st.Position = UDim2.new(0, 6, 0, 0); st.BackgroundTransparency = 1
    st.TextColor3 = T.muted; st.TextSize = 10; st.Font = Enum.Font.Gotham
    st.TextXAlignment = Enum.TextXAlignment.Left; st.RichText = true
    st.TextStrokeColor3 = Color3.new(0,0,0); st.TextStrokeTransparency = 0.3
    st.Parent = sb

    local hw = (W - 36) / 2
    local content_h = H - title_h - tab_h - 28 - 20

    ---------- combat page ----------
    local cp = pages[1]
    local function add_sub(list, row, parent_visible)
        row.Visible = parent_visible
        list[#list + 1] = row
        return row
    end
    local top_h = math.floor((content_h - 8) * 0.40)
    local bot_h = content_h - top_h - 8

    -- core parry: only the two target toggles live here
    local gb_parry = make_groupbox(cp, "parry", UDim2.new(0, 0, 0, 4), UDim2.new(0, hw, 0, top_h))
    local parry_subs = {}
    local function parry_show(v) for _, r in ipairs(parry_subs) do r.Visible = v end end
    make_toggle(gb_parry, "enabled", C.parry_on, 0, function(v)
        C.parry_on = v
        if not v and G.down then force_release_block() end
        parry_show(v)
    end)
    add_sub(parry_subs, make_toggle(gb_parry, "npc auto parry", C.npc_parry, 1, function(v) C.npc_parry = v end, true), C.parry_on)
    add_sub(parry_subs, make_toggle(gb_parry, "zombie auto parry", C.zombie_parry, 2, function(v) C.zombie_parry = v end, true), C.parry_on)

    -- dodge
    local gb_dodge = make_groupbox(cp, "dodge", UDim2.new(0, 0, 0, top_h + 8), UDim2.new(0, hw, 0, bot_h))
    local dodge_subs = {}
    local guard_threshold_row
    local function dodge_show(v)
        for _, r in ipairs(dodge_subs) do r.Visible = v end
        if guard_threshold_row then guard_threshold_row.Visible = v and C.guard_dodge end
    end
    make_toggle(gb_dodge, "enabled", C.dodge_on, 0, function(v)
        C.dodge_on = v
        dodge_show(v)
    end)
    add_sub(dodge_subs, make_toggle(gb_dodge, "guard-dodge", C.guard_dodge, 1, function(v)
        C.guard_dodge = v
        if guard_threshold_row then guard_threshold_row.Visible = C.dodge_on and v end
    end, true), C.dodge_on)
    guard_threshold_row = make_slider(gb_dodge, "guard threshold", 50, 100, 5, C.guard_dodge_pct, 2,
        function(v) return fmt("%d%%", v) end,
        function(v) C.guard_dodge_pct = v end, true)
    guard_threshold_row.Visible = C.dodge_on and C.guard_dodge

    -- counter
    local gb_counter = make_groupbox(cp, "counter", UDim2.new(0, hw + 8, 0, 4), UDim2.new(0, hw, 0, top_h))
    local counter_subs = {}
    local function counter_show(v) for _, r in ipairs(counter_subs) do r.Visible = v end end
    make_toggle(gb_counter, "auto counter-attack", C.auto_counter, 0, function(v)
        C.auto_counter = v
        S.counter_locked = not v
        counter_show(v)
        if not v and S.cancel_counter then S.cancel_counter() end
    end)
    add_sub(counter_subs, make_toggle(gb_counter, "smart mode", C.smart_counter, 1, function(v) C.smart_counter = v end, true), C.auto_counter)
    add_sub(counter_subs, make_toggle(gb_counter, "fast strike only", C.fast_strike, 2, function(v) C.fast_strike = v end, true), C.auto_counter)

    -- style / handling (moved out of the parry list)
    local gb_style = make_groupbox(cp, "style", UDim2.new(0, hw + 8, 0, top_h + 8), UDim2.new(0, hw, 0, bot_h))
    make_toggle(gb_style, "auto unsheathe", C.auto_unsheathe, 0, function(v) C.auto_unsheathe = v end)
    make_toggle(gb_style, "smooth face enemy", C.face_enemy, 1, function(v) C.face_enemy = v end)
    make_toggle(gb_style, "instant face enemy", C.instant_face, 2, function(v) C.instant_face = v end)
    make_toggle(gb_style, "anti-feint", C.anti_feint, 3, function(v) C.anti_feint = v end)
    make_toggle(gb_style, "combo predict", C.combo_predict, 4, function(v) C.combo_predict = v end)
    make_toggle(gb_style, "deflect zone", C.parry_zone, 5, function(v) C.parry_zone = v end)

    ---------- visual page ----------
    local vp = pages[2]
    local gb_entity = make_groupbox(vp, "entities", UDim2.new(0, 0, 0, 4), UDim2.new(0, hw, 0, content_h - 4))
    local esp_subs = {}
    local function esp_show(v) for _, r in ipairs(esp_subs) do r.Visible = v end end
    make_toggle(gb_entity, "esp enabled", C.esp_on, 0, function(v)
        C.esp_on = v
        esp_show(v)
    end)
    add_sub(esp_subs, make_toggle(gb_entity, "players", C.esp_players, 1, function(v) C.esp_players = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "npcs", C.esp_npcs, 2, function(v) C.esp_npcs = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "fragments", C.esp_frags, 3, function(v) C.esp_frags = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "lore scraps", C.esp_lore, 4, function(v) C.esp_lore = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "weapon name", C.esp_weapon, 5, function(v) C.esp_weapon = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "health bars", C.esp_hp, 6, function(v) C.esp_hp = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "distance", C.esp_dist, 7, function(v) C.esp_dist = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "posture ESP", C.esp_exhaustion, 8, function(v) C.esp_exhaustion = v end, true), C.esp_on)
    add_sub(esp_subs, make_toggle(gb_entity, "weapon matchup", C.matchup_overlay, 9, function(v) C.matchup_overlay = v end, true), C.esp_on)
    add_sub(esp_subs, make_slider(gb_entity, "scan range", 10, 60, 5, C.scan_range, 10,
        function(v) return fmt("%dm", v) end,
        function(v) C.scan_range = v end, true), C.esp_on)

    local clr_h = math.floor(content_h * 0.48)
    local gb_colors = make_groupbox(vp, "colors", UDim2.new(0, hw + 8, 0, 4), UDim2.new(0, hw, 0, clr_h - 4))
    make_color(gb_colors, "player", C.col_player, 0, function(v) C.col_player = v end)
    make_color(gb_colors, "npc", C.col_npc, 1, function(v) C.col_npc = v end)
    make_color(gb_colors, "fragment", C.col_frag, 2, function(v) C.col_frag = v end)
    make_color(gb_colors, "lore scrap", C.col_lore, 3, function(v) C.col_lore = v end)
    make_color(gb_colors, "ally", C.col_ally, 4, function(v) C.col_ally = v end)

    local gb_hl = make_groupbox(vp, "highlight", UDim2.new(0, hw + 8, 0, clr_h + 4), UDim2.new(0, hw, 0, content_h - clr_h - 8))
    make_slider(gb_hl, "fill opacity", 0, 100, 5, math.floor((1 - C.hl_fill) * 100), 0,
        function(v) return fmt("%d%%", v) end,
        function(v) C.hl_fill = 1 - (v / 100) end)
    make_slider(gb_hl, "outline opacity", 0, 100, 5, math.floor((1 - C.hl_outline) * 100), 1,
        function(v) return fmt("%d%%", v) end,
        function(v) C.hl_outline = 1 - (v / 100) end)
    make_slider(gb_hl, "esp range", 20, 500, 10, C.esp_range, 2,
        function(v) return fmt("%dm", v) end,
        function(v) C.esp_range = v end)
    make_toggle(gb_hl, "parry flash", C.parry_visual, 3, function(v) C.parry_visual = v; S.sync_parry_visual() end)

    ---------- skins page ----------
    local skp = pages[3]
    local gb_skin_page = make_groupbox(skp, "skins (visual)", UDim2.new(0, 0, 0, 4), UDim2.new(1, 0, 0, content_h - 4))
    make_toggle(gb_skin_page, "visual skin changer", C.skin_changer, 0, function(v)
        C.skin_changer = v
        if not v then
            for k in pairs(_vny_extras.skin_pick) do _vny_extras.skin_pick[k] = nil end
            _vny_extras.skin_restore = true
        end
    end)
    local sk_hint = Instance.new("TextLabel")
    sk_hint.Size = UDim2.new(1, -6, 0, 16); sk_hint.BackgroundTransparency = 1
    sk_hint.Text = "click a weapon to open its skins (client-side visual only)"
    sk_hint.TextColor3 = T.muted; sk_hint.TextSize = 9; sk_hint.Font = Enum.Font.Gotham
    sk_hint.TextXAlignment = Enum.TextXAlignment.Left; sk_hint.LayoutOrder = 5; sk_hint.Parent = gb_skin_page
    _vny_extras.build_skin_accordion(gb_skin_page, 10, false)

    ---------- misc page ----------
    local mp = pages[4]
    local social_h = 76  -- 2 toggles + header

    -- social filters
    local gb_social = make_groupbox(mp, "social", UDim2.new(0, 0, 0, 4), UDim2.new(0, hw, 0, social_h))
    make_toggle(gb_social, "skip party members", C.skip_party, 0, function(v) C.skip_party = v end)
    make_toggle(gb_social, "skip clan members", C.skip_clan, 1, function(v) C.skip_clan = v end)

    -- automation + system
    local gb_auto = make_groupbox(mp, "automation", UDim2.new(0, 0, 0, social_h + 12), UDim2.new(0, hw, 0, content_h - social_h - 16))
    make_toggle(gb_auto, "auto collect fragments", C.auto_collect, 0, function(v) C.auto_collect = v end)
    make_toggle(gb_auto, "ignore fragment weight", C.ignore_fragment_weight, 3, function(v)
        C.ignore_fragment_weight = v
        if apply_ignore_fragment_weight then apply_ignore_fragment_weight() end
    end)
    make_toggle(gb_auto, "no fall stun", C.no_fall_stun, 1, function(v) C.no_fall_stun = v end)
    make_toggle(gb_auto, "faster weapon draw", C.fast_draw, 2, function(v) C.fast_draw = v end)
    -- whitelist (right column, full height)
    local gb_wl = make_groupbox(mp, "whitelist", UDim2.new(0, hw + 8, 0, 4), UDim2.new(0, hw, 0, content_h - 4))

    -- keybind hint at top
    local wl_hint = Instance.new("TextLabel")
    wl_hint.Size = UDim2.new(1, 0, 0, 16); wl_hint.BackgroundTransparency = 1
    wl_hint.TextColor3 = T.muted; wl_hint.TextSize = 9; wl_hint.Font = Enum.Font.Gotham
    wl_hint.TextXAlignment = Enum.TextXAlignment.Left
    wl_hint.LayoutOrder = -2; wl_hint.Parent = gb_wl
    local function update_wl_hint()
        local k = C.key_whitelist
        if k == "" then
            wl_hint.Text = "keybind: none (set in keybinds tab)"
        else
            wl_hint.Text = fmt("aim at player + middle click (or [%s])", k ~= "" and k or "keybind")
        end
    end
    update_wl_hint()

    -- section: active whitelist
    local wl_header = Instance.new("TextLabel")
    wl_header.Size = UDim2.new(1, 0, 0, 14); wl_header.BackgroundTransparency = 1
    wl_header.TextColor3 = T.accent; wl_header.TextSize = 10; wl_header.Font = Enum.Font.GothamBold
    wl_header.TextXAlignment = Enum.TextXAlignment.Left
    wl_header.Text = "active"; wl_header.LayoutOrder = -1; wl_header.Parent = gb_wl

    local wl_list_frame = Instance.new("Frame")
    wl_list_frame.Size = UDim2.new(1, 0, 0, 0); wl_list_frame.AutomaticSize = Enum.AutomaticSize.Y
    wl_list_frame.BackgroundTransparency = 1; wl_list_frame.LayoutOrder = 0; wl_list_frame.Parent = gb_wl
    local wl_lay = Instance.new("UIListLayout")
    wl_lay.SortOrder = Enum.SortOrder.LayoutOrder; wl_lay.Padding = UDim.new(0, 2); wl_lay.Parent = wl_list_frame

    local refresh_nearby -- forward declare for cross-reference
    local function refresh_wl_list()
        for _, c in ipairs(wl_list_frame:GetChildren()) do
            if c:IsA("Frame") then c:Destroy() end
        end
        if #C.whitelist == 0 then
            local empty = Instance.new("Frame")
            empty.Size = UDim2.new(1, 0, 0, 16); empty.BackgroundTransparency = 1
            empty.LayoutOrder = 0; empty.Parent = wl_list_frame
            local el = Instance.new("TextLabel")
            el.Size = UDim2.new(1, 0, 1, 0); el.BackgroundTransparency = 1
            el.TextColor3 = T.muted; el.TextSize = 9; el.Font = Enum.Font.Gotham
            el.TextXAlignment = Enum.TextXAlignment.Left
            el.Text = "none"; el.Parent = empty
            return
        end
        for i, name in ipairs(C.whitelist) do
            local row = Instance.new("Frame")
            row.Size = UDim2.new(1, 0, 0, 20); row.LayoutOrder = i
            row.BackgroundColor3 = T.well; row.BackgroundTransparency = 0.5; row.Parent = wl_list_frame
            Instance.new("UICorner", row).CornerRadius = UDim.new(0, 3)

            local lbl = Instance.new("TextLabel")
            lbl.Size = UDim2.new(1, -28, 1, 0); lbl.Position = UDim2.new(0, 4, 0, 0)
            lbl.BackgroundTransparency = 1
            lbl.TextColor3 = T.pos; lbl.TextSize = 10; lbl.Font = Enum.Font.Gotham
            lbl.TextXAlignment = Enum.TextXAlignment.Left
            lbl.Text = name; lbl.Parent = row

            local rm = Instance.new("TextButton")
            rm.Size = UDim2.new(0, 20, 0, 20); rm.Position = UDim2.new(1, -20, 0, 0)
            rm.BackgroundTransparency = 1; rm.TextColor3 = T.neg
            rm.TextSize = 14; rm.Font = Enum.Font.GothamBold; rm.Text = "×"
            rm.AutoButtonColor = true; rm.Parent = row

            rm.MouseButton1Click:Connect(function()
                table.remove(C.whitelist, i)
                wl_cache = {}
                refresh_wl_list()
                refresh_nearby()
                pcall(save_config, C)
            end)
        end
    end

    -- section: nearby players
    local nb_header = Instance.new("TextLabel")
    nb_header.Size = UDim2.new(1, 0, 0, 14); nb_header.BackgroundTransparency = 1
    nb_header.TextColor3 = T.accent; nb_header.TextSize = 10; nb_header.Font = Enum.Font.GothamBold
    nb_header.TextXAlignment = Enum.TextXAlignment.Left
    nb_header.Text = "nearby players"; nb_header.LayoutOrder = 100; nb_header.Parent = gb_wl

    local nearby_frame = Instance.new("Frame")
    nearby_frame.Size = UDim2.new(1, 0, 0, 0); nearby_frame.AutomaticSize = Enum.AutomaticSize.Y
    nearby_frame.BackgroundTransparency = 1; nearby_frame.LayoutOrder = 101; nearby_frame.Parent = gb_wl
    local nearby_lay = Instance.new("UIListLayout")
    nearby_lay.SortOrder = Enum.SortOrder.LayoutOrder; nearby_lay.Padding = UDim.new(0, 2); nearby_lay.Parent = nearby_frame

    refresh_nearby = function()
        for _, c in ipairs(nearby_frame:GetChildren()) do
            if c:IsA("Frame") then c:Destroy() end
        end
        local idx = 0
        for _, p in ipairs(Players:GetPlayers()) do
            if p == LP then continue end
            idx += 1
            local dn = p.DisplayName
            local already = false
            for _, wn in ipairs(C.whitelist) do
                if wn == dn then already = true; break end
            end

            local row = Instance.new("Frame")
            row.Size = UDim2.new(1, 0, 0, 20); row.LayoutOrder = idx
            row.BackgroundColor3 = T.well; row.BackgroundTransparency = already and 0.3 or 0.6; row.Parent = nearby_frame
            Instance.new("UICorner", row).CornerRadius = UDim.new(0, 3)

            -- make entire row clickable
            local btn_row = Instance.new("TextButton")
            btn_row.Size = UDim2.new(1, 0, 1, 0); btn_row.BackgroundTransparency = 1
            btn_row.Text = ""; btn_row.AutoButtonColor = false; btn_row.Parent = row

            local lbl = Instance.new("TextLabel")
            lbl.Size = UDim2.new(1, -30, 1, 0); lbl.Position = UDim2.new(0, 4, 0, 0)
            lbl.BackgroundTransparency = 1
            lbl.TextColor3 = already and T.pos or T.sec; lbl.TextSize = 10
            lbl.Font = Enum.Font.Gotham; lbl.TextXAlignment = Enum.TextXAlignment.Left
            lbl.Text = dn; lbl.Parent = row

            local icon = Instance.new("TextLabel")
            icon.Size = UDim2.new(0, 20, 0, 20); icon.Position = UDim2.new(1, -22, 0, 0)
            icon.BackgroundTransparency = 1
            icon.TextColor3 = already and T.pos or T.muted; icon.TextSize = 12
            icon.Font = Enum.Font.GothamBold
            icon.Text = already and "✓" or "+"; icon.Parent = row

            btn_row.MouseButton1Click:Connect(function()
                if already then
                    for j, wn in ipairs(C.whitelist) do
                        if wn == dn then table.remove(C.whitelist, j); break end
                    end
                else
                    table.insert(C.whitelist, dn)
                end
                wl_cache = {}
                refresh_wl_list()
                refresh_nearby()
                pcall(save_config, C)
            end)
        end
        if idx == 0 then
            local empty = Instance.new("Frame")
            empty.Size = UDim2.new(1, 0, 0, 16); empty.BackgroundTransparency = 1
            empty.LayoutOrder = 0; empty.Parent = nearby_frame
            local el = Instance.new("TextLabel")
            el.Size = UDim2.new(1, 0, 1, 0); el.BackgroundTransparency = 1
            el.TextColor3 = T.muted; el.TextSize = 9; el.Font = Enum.Font.Gotham
            el.Text = "no other players"; el.Parent = empty
        end
    end
    refresh_wl_list()
    refresh_nearby()

    -- auto-refresh nearby list every 5s
    task.spawn(function()
        while S.running and task.wait(5) do
            if mp and mp.Parent then
                pcall(refresh_nearby)
                update_wl_hint()
            end
        end
    end)

    ---------- keybinds page ----------
    local kbp = pages[5]
    local gb_sys_keys = make_groupbox(kbp, "system", UDim2.new(0, 0, 0, 4), UDim2.new(0, hw, 0, content_h/2 - 4))
    make_keybind(gb_sys_keys, "toggle menu", "key_menu", 0)
    make_keybind(gb_sys_keys, "unhook", "key_unhook", 1)

    local gb_feat_keys = make_groupbox(kbp, "features", UDim2.new(0, 0, 0, content_h/2 + 4), UDim2.new(0, hw, 0, content_h/2 - 4))
    make_keybind(gb_feat_keys, "toggle parry", "key_parry", 0)
    make_keybind(gb_feat_keys, "toggle dodge", "key_dodge", 1)
    make_keybind(gb_feat_keys, "toggle esp", "key_esp", 2)
    make_keybind(gb_feat_keys, "whitelist toggle", "key_whitelist", 3)

    local gb_info = make_groupbox(kbp, "info", UDim2.new(0, hw + 8, 0, 4), UDim2.new(0, hw, 0, content_h - 4))
    make_label(gb_info, "v5.80 | VNY // remnant", 0, T.muted)
    make_label(gb_info, "click keybind, press key | ESC = clear", 1, T.sec)
    make_label(gb_info, "HUDs: drag while menu open, scroll to resize", 2, T.sec)
    make_label(gb_info, "", 3)
    local rs_title = make_label(gb_info, "resurgence monitor", 4, T.accent)
    local rs_box = Instance.new("TextLabel")
    rs_box.Size = UDim2.new(1, -4, 0, 195)
    rs_box.BackgroundTransparency = 1
    rs_box.Text = ""
    rs_box.TextColor3 = T.sec
    rs_box.TextSize = 10
    rs_box.Font = Enum.Font.Gotham
    rs_box.TextWrapped = true
    rs_box.TextXAlignment = Enum.TextXAlignment.Left
    rs_box.TextYAlignment = Enum.TextYAlignment.Top
    rs_box.TextStrokeColor3 = Color3.new(0, 0, 0)
    rs_box.TextStrokeTransparency = 0.3
    rs_box.LayoutOrder = 5
    rs_box.Parent = gb_info
    task.spawn(function()
        while rs_box and rs_box.Parent and S.running do
            local ok, lines, state, color = pcall(get_resurgence_lines)
            if ok and type(lines) == "table" then
                rs_title.Text = "resurgence monitor · " .. tostring(state)
                rs_title.TextColor3 = color or T.accent
                local out = {}
                for i = 1, #lines do
                    if lines[i] and lines[i] ~= "" then out[#out + 1] = lines[i] end
                end
                rs_box.Text = table.concat(out, "\n")
                rs_box.TextColor3 = T.sec
            end
            task.wait(1)
        end
    end)

    ---------- config page ----------
    print("[vny] building config page...")
    local cfp = pages[6]
    local gb_settings = make_groupbox(cfp, "settings", UDim2.new(0, 0, 0, 4), UDim2.new(0, hw, 0, content_h - 4))
    make_toggle(gb_settings, "feature HUD", C.hud_visible, 0, function(v) C.hud_visible = v end)
    make_toggle(gb_settings, "pit info HUD", C.arena_hud_visible, 1, function(v) C.arena_hud_visible = v end)
    make_slider(gb_settings, "hud text size", 8, 18, 1, C.hud_scale, 2,
        function(v) return fmt("%dpx", v) end,
        function(v) C.hud_scale = v; if build_hud then task.defer(build_hud) end end)
    local gb_system = make_groupbox(cfp, "system", UDim2.new(0, hw + 8, 0, 4), UDim2.new(0, hw, 0, content_h - 4))
    make_button(gb_system, "SAVE CONFIG", 0, T.pos, function()
        local ok = save_config(C)
        print(ok and "[vny] config saved" or "[vny] save failed")
    end)
    make_button(gb_system, "LOAD CONFIG", 1, T.muted, function()
        local loaded = load_config()
        if loaded then
            for k, v in pairs(loaded) do
                if DEFAULT_CFG[k] ~= nil then C[k] = v end
            end
            S.counter_locked = (C.auto_counter ~= true)
            if S.counter_locked and S.cancel_counter then S.cancel_counter() end
            print("[vny] config loaded"); task.defer(build_menu)
        else
            print("[vny] no saved config found")
        end
    end)
    make_button(gb_system, "RESET DEFAULTS", 2, T.warn, function()
        for k, v in pairs(DEFAULT_CFG) do
            if type(v) == "table" and #v == 3 then
                C[k] = Color3.fromRGB(v[1], v[2], v[3])
            else
                C[k] = v
            end
        end
        S.counter_locked = (C.auto_counter ~= true)
        print("[vny] reset to defaults"); task.defer(build_menu)
    end)
    make_button(gb_system, "UNHOOK", 3, T.neg, unhook)

    ---------- drag (from title bar) ----------
    local dragging, ds, ws = false, nil, nil
    title_bar.InputBegan:Connect(function(i)
        if i.UserInputType == Enum.UserInputType.MouseButton1 then
            dragging = true; ds = i.Position; ws = border.Position
        end
    end)
    title_bar.InputEnded:Connect(function(i)
        if i.UserInputType == Enum.UserInputType.MouseButton1 then dragging = false end
    end)

    S.conns.drag = UIS.InputChanged:Connect(function(input)
        if dragging and input.UserInputType == Enum.UserInputType.MouseMovement then
            local d = input.Position - ds
            border.Position = UDim2.new(ws.X.Scale, ws.X.Offset+d.X, ws.Y.Scale, ws.Y.Offset+d.Y)
        end
        if drag_track and input.UserInputType == Enum.UserInputType.MouseMovement then
            if drag_fn then drag_fn(input) end
        end
    end)
    S.conns.drag_end = UIS.InputEnded:Connect(function(input)
        if input.UserInputType == Enum.UserInputType.MouseButton1 then
            dragging = false; drag_track = nil; drag_fn = nil
        end
    end)

    -- status loop (0.5s, skip if unchanged)
    local last_status_text = ""
    task.spawn(function()
        while gui and gui.Parent and S.running do
            local s = sb:FindFirstChild("S")
            if s then
                local mode
                local mi = classify_pit_mode(S.arena_mode)
                local phase = pit_status_suffix()
                if S.in_arena then
                    local label = mi and mi.short or "PIT"
                    local clr = mi and mi.color or "#e5484d"
                    mode = '<font color="'..clr..'">'..label..'</font>'
                    if phase ~= "" then mode = mode .. ' <font color="#d0d0d0">'..phase..'</font>' end
                elseif S.in_arena_building and next(S.arena_fighters) then
                    local label = mi and mi.short or "PIT"
                    local clr = mi and mi.color or "#b5b5b5"
                    mode = '<font color="'..clr..'">'..label..'</font> <font color="#b5b5b5">spectating</font>'
                elseif S.in_arena_building and mi then
                    mode = '<font color="'..mi.color..'">'..mi.short..'</font>'
                else
                    mode = "street"
                end
                local target = ""
                if S.in_arena and S.arena_opp then
                    local n = 0
                    for _ in pairs(S.arena_fighters) do n = n + 1 end
                    target = " vs " .. S.arena_opp.Name .. (n > 1 and (" +"..(n-1)) or "")
                end
                local txt = fmt('%s%s  |  P:<font color="#ffffff">%d</font> D:%d F:%d  |  %d ent',
                    mode, target, S.parries, S.dodges, S.feints, #S.combat_ents)
                if txt ~= last_status_text then
                    s.Text = txt
                    last_status_text = txt
                end
            end
            task.wait(0.5)
        end
    end)

end

------------ init ------------
local n_atk = 0
for _ in pairs(ATTACKS) do n_atk += 1 end

S.conns.combat = RunService.Heartbeat:Connect(combat_tick)

-- pistol: hook all PistolShot remotes for parry detection
-- PistolShotWindup = PRIMARY (fires at aim start, ~0.38-0.60s before shot)
-- PistolShotRelease = STANDOFF (fires when hold-shot is released)
-- PistolShotFired = BACKUP (fires when bullet exists, late due to network)
-- PistolShotCancel = CLEANUP (shot cancelled/feinted)
pcall(function()
    local cr = game:GetService("ReplicatedStorage"):FindFirstChild("CombatRemotes")
    if not cr then return end

    -- PRIMARY: detect wind-up start
    local windup = cr:FindFirstChild("PistolShotWindup")
    if windup and windup:IsA("RemoteEvent") then
        S.conns.pistol_windup = windup.OnClientEvent:Connect(function(char, ...)
            if not C.parry_on or S.pvp_safe then return end
            if typeof(char) ~= "Instance" then return end
            if char == LP.Character then return end
            -- try to identify shot type from extra args
            local args = {...}
            local is_standoff = false
            local shot_kind = (type(args[1]) == "string") and args[1] or nil
            if shot_kind == "Standoff" then is_standoff = true end
            pcall(function()
                for _, a in ipairs(args) do
                    if type(a) == "string" and a:lower():find("standoff") then
                        is_standoff = true
                    elseif type(a) == "table" and a.Clip and type(a.Clip) == "string"
                        and a.Clip:find("Standoff") then
                        is_standoff = true
                    end
                end
            end)
            S.pistol_windups[char] = { time = tick(), parried = false, standoff = is_standoff, kind = shot_kind }
            dbg(fmt("PISTOL WINDUP %s%s", char.Name, is_standoff and " [SO]" or ""))
        end)
    end

    -- STANDOFF: hook PistolShotRelease for hold-shot release timing
    local release = cr:FindFirstChild("PistolShotRelease")
    if release and release:IsA("RemoteEvent") then
        S.conns.pistol_release = release.OnClientEvent:Connect(function(char, ...)
            if not C.parry_on or S.pvp_safe then return end
            if typeof(char) ~= "Instance" then return end
            if char == LP.Character then return end
            local my_char = LP.Character
            if not my_char then return end
            local my_r = my_char:FindFirstChild("HumanoidRootPart")
            local er = char:FindFirstChild("HumanoidRootPart")
            if not my_r or not er then return end
            local dist = (my_r.Position - er.Position).Magnitude
            if dist > 20 then return end
            -- [v5.66] parry always defends (party/clan/whitelist skip applies to counter only)
            local n = tick()
            if (n - S.last_p) < 0.10 then return end
            -- standoff release: bullet fires soon after this
            -- delay parry by travel_time - deflect_center for optimal hit
            local travel = dist / PISTOL_PROJ_SPEED
            local delay = math.max(0, travel - 0.07)  -- slightly earlier than center
            if delay < 0.02 then
                -- very close: parry now
                S.last_p = n
                S.parries += 1
                smooth_face(my_r, er)
                guard_request_now(n + 0.30, "pistol_so")
                if S.pistol_windups[char] then S.pistol_windups[char].parried = true end
                dbg(fmt("PISTOL SO-RELEASE d=%.0f", dist))
            else
                -- schedule delayed parry
                task.delay(delay, function()
                    local t = tick()
                    if (t - S.last_p) < 0.10 then return end
                    local mc = LP.Character
                    if not mc then return end
                    local mhr = mc:FindFirstChild("HumanoidRootPart")
                    if not mhr then return end
                    local ehr = char and char:FindFirstChild("HumanoidRootPart")
                    if ehr then smooth_face(mhr, ehr) end
                    S.last_p = t
                    S.parries += 1
                    guard_request_now(t + 0.30, "pistol_so")
                    if S.pistol_windups[char] then S.pistol_windups[char].parried = true end
                    dbg(fmt("PISTOL SO-RELEASE DELAYED d=%.0f dt=%.3f", dist, delay))
                end)
            end
        end)
    end

    -- BACKUP: PistolShotFired for shots that slipped through
    local fired = cr:FindFirstChild("PistolShotFired")
    if fired and fired:IsA("RemoteEvent") then
        S.conns.pistol_fired = fired.OnClientEvent:Connect(function(char, ...)
            if not C.parry_on or S.pvp_safe then return end
            if typeof(char) ~= "Instance" then return end
            if char == LP.Character then return end
            local my_char = LP.Character
            if not my_char then return end
            local my_r = my_char:FindFirstChild("HumanoidRootPart")
            local er = char and char:FindFirstChild("HumanoidRootPart")
            if not my_r or not er then return end
            local dist = (my_r.Position - er.Position).Magnitude
            -- network delay: bullet already traveled ~0.08*120=9.6 studs
            -- only useful at close range where bullet hasn't passed yet
            if dist > 12 then return end
            -- [v5.66] parry always defends (party/clan/whitelist skip applies to counter only)
            local n = tick()
            if (n - S.last_p) < 0.10 then return end
            -- skip if windup already handled this
            local wu = S.pistol_windups[char]
            if wu and wu.parried then return end
            -- emergency parry: travel time covers the remaining distance
            local remaining_travel = math.max(0, dist / PISTOL_PROJ_SPEED - 0.08)
            local delay = math.max(0, remaining_travel - 0.07)
            if delay < 0.02 then
                S.last_p = n
                S.parries += 1
                smooth_face(my_r, er)
                guard_request_now(n + 0.28, "pistol_fired")
                dbg(fmt("PISTOL FIRED BACKUP d=%.0f", dist))
            else
                task.delay(delay, function()
                    local t = tick()
                    if (t - S.last_p) < 0.10 then return end
                    S.last_p = t
                    S.parries += 1
                    guard_request_now(t + 0.28, "pistol_fired")
                    dbg(fmt("PISTOL FIRED BACKUP DELAYED d=%.0f", dist))
                end)
            end
        end)
    end

    -- CLEANUP: shot cancelled
    local cancel = cr:FindFirstChild("PistolShotCancel")
    if cancel and cancel:IsA("RemoteEvent") then
        S.conns.pistol_cancel = cancel.OnClientEvent:Connect(function(char, ...)
            if typeof(char) == "Instance" then
                S.pistol_windups[char] = nil
            end
        end)
    end

    -- CLEANUP: shot feinted (new v0.2 remote)
    local feint = cr:FindFirstChild("PistolShotFeint")
    if feint and feint:IsA("RemoteEvent") then
        S.conns.pistol_feint = feint.OnClientEvent:Connect(function(char, ...)
            if typeof(char) == "Instance" then
                S.pistol_windups[char] = nil
                dbg(fmt("PISTOL FEINT %s", tostring(char.Name)))
            end
        end)
    end

    -- ALT-PRIMARY: PistolShotStart (v0.2, fires at shot start, may replace or complement Windup)
    local start_ev = cr:FindFirstChild("PistolShotStart")
    if start_ev and start_ev:IsA("RemoteEvent") then
        S.conns.pistol_start = start_ev.OnClientEvent:Connect(function(char, ...)
            if not C.parry_on or S.pvp_safe then return end
            if typeof(char) ~= "Instance" then return end
            if char == LP.Character then return end
            -- if windup already tracked this, skip
            if S.pistol_windups[char] then return end
            -- treat like windup (may fire instead of or before PistolShotWindup)
            local args = {...}
            local is_standoff = false
            local shot_kind = (type(args[1]) == "string") and args[1] or nil
            if shot_kind == "Standoff" then is_standoff = true end
            pcall(function()
                for _, a in ipairs(args) do
                    if type(a) == "string" and a:lower():find("standoff") then
                        is_standoff = true
                    elseif type(a) == "table" then
                        for k, v in pairs(a) do
                            if type(v) == "string" and v:find("Standoff") then
                                is_standoff = true
                            end
                        end
                    end
                end
            end)
            S.pistol_windups[char] = { time = tick(), parried = false, standoff = is_standoff, kind = shot_kind }
            dbg(fmt("PISTOL START %s%s", char.Name, is_standoff and " [SO]" or ""))
        end)
    end

    -- ALT-FIRE: PistolShotFire (v0.2, actual fire moment — more precise than Fired)
    local fire = cr:FindFirstChild("PistolShotFire")
    if fire and fire:IsA("RemoteEvent") then
        S.conns.pistol_fire = fire.OnClientEvent:Connect(function(char, ...)
            if not C.parry_on or S.pvp_safe then return end
            if typeof(char) ~= "Instance" then return end
            if char == LP.Character then return end
            local my_char = LP.Character
            if not my_char then return end
            local my_r = my_char:FindFirstChild("HumanoidRootPart")
            local er = char and char:FindFirstChild("HumanoidRootPart")
            if not my_r or not er then return end
            local dist = (my_r.Position - er.Position).Magnitude
            if dist > 18 then return end
            -- [v5.66] parry always defends (party/clan/whitelist skip applies to counter only)
            local n = tick()
            if (n - S.last_p) < 0.10 then return end
            -- if windup already parried, skip
            local wu = S.pistol_windups[char]
            if wu and wu.parried then return end
            -- this is the fire moment: schedule parry based on travel time
            local travel = dist / PISTOL_PROJ_SPEED
            local delay = math.max(0, travel - 0.09)
            if delay < 0.02 then
                S.last_p = n
                S.parries += 1
                smooth_face(my_r, er)
                guard_request_now(n + 0.31, "pistol_fire")
                if wu then wu.parried = true end
                dbg(fmt("PISTOL FIRE d=%.0f", dist))
            else
                task.delay(delay, function()
                    local t = tick()
                    if (t - S.last_p) < 0.10 then return end
                    S.last_p = t
                    S.parries += 1
                    guard_request_now(t + 0.31, "pistol_fire")
                    if S.pistol_windups[char] then S.pistol_windups[char].parried = true end
                    dbg(fmt("PISTOL FIRE DELAYED d=%.0f dt=%.3f", dist, delay))
                end)
            end
        end)
    end

    -- STANDOFF HOLD: PistolShotHold (v0.2, marks standoff begin)
    local hold = cr:FindFirstChild("PistolShotHold")
    if hold and hold:IsA("RemoteEvent") then
        S.conns.pistol_hold = hold.OnClientEvent:Connect(function(char, ...)
            if typeof(char) ~= "Instance" then return end
            if char == LP.Character then return end
            -- mark existing windup as standoff
            local wu = S.pistol_windups[char]
            if wu then
                wu.standoff = true
                wu.kind = "Standoff"
            else
                S.pistol_windups[char] = { time = tick(), parried = false, standoff = true, kind = "Standoff" }
            end
            dbg(fmt("PISTOL HOLD %s", char.Name))
        end)
    end

end)

S.conns.respawn = LP.CharacterAdded:Connect(function()
    S.arena_opp = nil; S.in_arena = false; S.in_arena_building = false
    S.arena_fighters = {}; S.arena_mode = ""; S.tracking = {}; S.pistol_windups = {}
    S.last_parry_atk = {}
    if S._counter_pending_p2 then for k in pairs(S._counter_pending_p2) do S._counter_pending_p2[k] = nil end end
    S.my_combo_next = 1
    party_cache = {}  -- clear ally cache on respawn (team assignments may change)
    clan_cache = {}; _my_clan = nil; _my_clan_t = 0  -- clear clan cache
    -- old character's combat state is gone: resync block/counter state and release held inputs
    if force_release_block then pcall(force_release_block) end
    G.down = false
    block_release_at = 0
    _repress_at = 0
    _repress_hold = 0
    _counter_fire_time = 0
    _counter_next_allowed = 0
    _counter_last_attacker = nil
    _counter_backoff_until = 0
    S._last_hp = nil
    pcall(function()
        if VIM then
            VIM:SendMouseButtonEvent(0, 0, 0, false, game, 0)
            VIM:SendMouseButtonEvent(0, 0, 1, false, game, 0)
        end
    end)
    pcall(function()
        if _isMobile and _inputDispatcher and _inputDispatcher.Touch then
            _inputDispatcher.Touch("Attack", false)
            _inputDispatcher.Touch("Block", false)
        end
    end)
end)

-- gc caches when players leave (prevents stale data accumulation)
S.conns.player_removing = Players.PlayerRemoving:Connect(function(p)
    if p.Character then
        weapon_cache[p.Character] = nil
        party_cache[p.Character] = nil
        clan_cache[p.Character] = nil
        wl_cache[p.Character] = nil
        -- (ghost tracking removed)
        S.combo_state[p.Name] = nil
        S.enemy_exhaustion[p.Name] = nil
        S.pistol_windups[p.Character] = nil
        clear_esp(p.Character)
    end
end)

task.spawn(function()
    while S.running do pcall(update_esp); task.wait(0.4) end
end)

if not _isMobile then
    S.conns.mouse = RunService.RenderStepped:Connect(function()
        if S.menu_open then
            UIS.MouseBehavior = Enum.MouseBehavior.Default
            UIS.MouseIconEnabled = true
        end
    end)
end

local function whitelist_toggle_target()
    local cam = workspace.CurrentCamera
    local my_char = LP.Character
    local my_hrp = hrp(my_char)
    if not cam or not my_char or not my_hrp then return end
    local my_pos = my_hrp.Position
    local vp = cam.ViewportSize
    local center = Vector2.new(vp.X * 0.5, vp.Y * 0.5)
    local tol = math.clamp(vp.Y * 0.16, 70, 150)
    local best_plr, best_d = nil, math.huge

    for _, plr in ipairs(Players:GetPlayers()) do
        if plr ~= LP and plr.Character then
            local ch = plr.Character
            local hr = ch:FindFirstChild("HumanoidRootPart")
            local hum = ch:FindFirstChildOfClass("Humanoid")
            if hr and hum and hum.Health > 0 then
                local dist = (hr.Position - my_pos).Magnitude
                if dist <= 20.0 then
                    local aim = ch:FindFirstChild("Head") or hr
                    local pos, on_screen = cam:WorldToViewportPoint(aim.Position)
                    if on_screen and pos.Z > 0 then
                        local d = (Vector2.new(pos.X, pos.Y) - center).Magnitude
                        if d <= tol and d < best_d then
                            local origin = cam.CFrame.Position
                            local dir = aim.Position - origin
                            local target_dist = dir.Magnitude
                            if target_dist > 0.5 then
                                local rp = RaycastParams.new()
                                rp.FilterType = Enum.RaycastFilterType.Exclude
                                rp.FilterDescendantsInstances = { my_char, ch }
                                local res = workspace:Raycast(origin, dir, rp)
                                if not res or res.Distance >= target_dist - 0.75 then
                                    best_plr = plr
                                    best_d = d
                                end
                            end
                        end
                    end
                end
            end
        end
    end

    if not best_plr then return end
    local dn = best_plr.DisplayName
    local found_idx = nil
    for i, wn in ipairs(C.whitelist) do
        if wn == dn then found_idx = i; break end
    end
    if found_idx then
        table.remove(C.whitelist, found_idx)
        wl_cache = {}
        dbg(fmt("whitelist REMOVED: %s (now enemy)", dn))
        flash_color(T.neg, 0.6)
    else
        table.insert(C.whitelist, dn)
        wl_cache = {}
        dbg(fmt("whitelist ADDED: %s (now ally)", dn))
        flash_color(T.pos, 0.6)
    end
    pcall(save_config, C)
end

S.conns.keys = UIS.InputBegan:Connect(function(input, gpe)
    if gpe then return end
    -- resolve input name: keyboard keys + mouse buttons
    local name
    if input.UserInputType == Enum.UserInputType.Keyboard then
        local kc = input.KeyCode
        if kc == Enum.KeyCode.Unknown then return end
        name = kc.Name
    elseif input.UserInputType == Enum.UserInputType.MouseButton2 then
        name = "MouseButton2"
    elseif input.UserInputType == Enum.UserInputType.MouseButton3 then
        name = "MouseButton3"
    else
        return
    end

    -- system keybinds
    if name == C.key_menu then
        S.menu_open = not S.menu_open
        if menu_frame then menu_frame.Visible = S.menu_open end
        -- mobile: also toggle overlay + hide fab
        if _isMobile and menu_gui then
            local ov = menu_gui:FindFirstChild("TextButton")
            if ov then ov.Visible = S.menu_open end
            local fb = menu_gui:FindFirstChildWhichIsA("ImageButton")
            if fb then fb.Visible = not S.menu_open end
        end
    elseif name == C.key_unhook then
        unhook()
    end

    -- feature keybinds (only if assigned)
    if C.key_parry ~= "" and name == C.key_parry then
        C.parry_on = not C.parry_on
        if not C.parry_on and G.down then force_release_block() end
        dbg("parry: " .. tostring(C.parry_on))
    end
    if C.key_dodge ~= "" and name == C.key_dodge then
        C.dodge_on = not C.dodge_on
        dbg("dodge: " .. tostring(C.dodge_on))
    end
    if C.key_esp ~= "" and name == C.key_esp then
        C.esp_on = not C.esp_on
        dbg("esp: " .. tostring(C.esp_on))
    end
    -- middle mouse click always works; the configured keybind (if any) is an extra trigger
    if name == "MouseButton3" or (C.key_whitelist ~= "" and name == C.key_whitelist) then
        whitelist_toggle_target()
    end
end)

------------ parry zone ESP (v5.74 rewrite, Drawing API with GUI fallback) ------------
-- Ground-projected 210 degree guard arc (block arc = CombatConfig.BLOCK_ARC_DEGREES)
-- at 8 studs. Drawing lines when the executor supports them, ScreenGui frame-lines
-- otherwise. Segment visibility follows camera depth per segment.
do
    local ZONE_R = 8
    local SEGMENTS = ZONE_ARC_SEGS
    local HALF_ARC = ZONE_HALF_ARC
    local THICKNESS = 1.5
    local inset = Vector2.new(0, 0)
    pcall(function() inset = game:GetService("GuiService"):GetGuiInset() end)

    local drawing_ok = false
    if Drawing and type(Drawing.new) == "function" then
        drawing_ok = pcall(function()
            local probe = Drawing.new("Line")
            if probe then pcall(function() probe:Remove() end) end
        end)
    end

    local mode = "gui"
    local lines = {}
    local fallback_gui = nil

    if drawing_ok then
        local built = pcall(function()
            for i = 1, SEGMENTS + 2 do
                local line = Drawing.new("Line")
                line.Color = Color3.fromRGB(255, 255, 255)
                line.Thickness = 1
                line.Transparency = 0.7
                line.Visible = false
                zone_drawings[i] = line
                lines[i] = line
            end
        end)
        if built and lines[1] then
            mode = "drawing"
        else
            for i = 1, SEGMENTS + 2 do
                local old = zone_drawings[i]
                zone_drawings[i] = nil
                if old then pcall(function() old:Remove() end) end
            end
            lines = {}
        end
    end

    if mode ~= "drawing" then
        pcall(function()
            fallback_gui = Instance.new("ScreenGui")
            fallback_gui.Name = "VNY_DZ"
            fallback_gui.ResetOnSpawn = false
            fallback_gui.IgnoreGuiInset = true
            fallback_gui.DisplayOrder = 9999
            fallback_gui.Parent = gui_parent or game:GetService("CoreGui")
            for i = 1, SEGMENTS + 2 do
                local frame = Instance.new("Frame")
                frame.BackgroundColor3 = Color3.fromRGB(255, 255, 255)
                frame.BackgroundTransparency = 0.3
                frame.BorderSizePixel = 0
                frame.AnchorPoint = Vector2.new(0, 0.5)
                frame.Visible = false
                frame.ZIndex = 9999
                frame.Parent = fallback_gui
                lines[i] = frame
                zone_drawings[i] = frame
            end
        end)
    end

    local function hide_segment(i)
        local l = lines[i]
        if l then l.Visible = false end
    end
    local function hide_all()
        for i = 1, SEGMENTS + 2 do hide_segment(i) end
    end
    local function draw_segment(i, a, b)
        local l = lines[i]
        if not l then return end
        if mode == "drawing" then
            l.From = a; l.To = b; l.Visible = true
        else
            local dx, dy = b.X - a.X, b.Y - a.Y
            local len = math.sqrt(dx * dx + dy * dy)
            if len < 0.75 then l.Visible = false; return end
            l.Size = UDim2.new(0, math.ceil(len), 0, THICKNESS)
            l.Position = UDim2.new(0, a.X, 0, a.Y)
            l.Rotation = math.deg(math.atan2(dy, dx))
            l.Visible = true
        end
    end

    local function render_zone()
        local ch = LP.Character
        local root = ch and ch:FindFirstChild("HumanoidRootPart")
        local cam = workspace.CurrentCamera
        if not (C.parry_zone and C.parry_on and not S.pvp_safe and root and cam) then
            hide_all(); return
        end
        local cf = root.CFrame
        local pos = cf.Position
        local foot_y = pos.Y - 1.5
        local look = cf.LookVector
        local fwd = Vector3.new(look.X, 0, look.Z)
        if fwd.Magnitude < 0.01 then hide_all(); return end
        fwd = fwd.Unit
        local base_angle = math.atan2(fwd.X, fwd.Z)
        local center_w = Vector3.new(pos.X, foot_y, pos.Z)
        local cs = cam:WorldToViewportPoint(center_w)
        local center_2d = Vector2.new(cs.X, cs.Y) + inset
        local center_front = (cs.Z or 0) > 0.05

        local pts = {}
        local front = {}
        local first_front, last_front = nil, nil
        for i = 0, SEGMENTS do
            local ang = base_angle + (-HALF_ARC + (2 * HALF_ARC * i / SEGMENTS))
            local wx = center_w.X + math.sin(ang) * ZONE_R
            local wz = center_w.Z + math.cos(ang) * ZONE_R
            local sp = cam:WorldToViewportPoint(Vector3.new(wx, foot_y, wz))
            pts[i] = Vector2.new(sp.X, sp.Y) + inset
            local is_front = (sp.Z or 0) > 0.05
            front[i] = is_front
            if is_front then
                if not first_front then first_front = i end
                last_front = i
            end
        end
        if not first_front then hide_all(); return end
        for i = 1, SEGMENTS do
            if front[i - 1] and front[i] then draw_segment(i, pts[i - 1], pts[i])
            else hide_segment(i) end
        end
        if center_front then
            draw_segment(SEGMENTS + 1, center_2d, pts[first_front])
            draw_segment(SEGMENTS + 2, center_2d, pts[last_front])
        else
            hide_segment(SEGMENTS + 1)
            hide_segment(SEGMENTS + 2)
        end
    end

    S.conns.zone = RunService.RenderStepped:Connect(render_zone)
end

------------ resurgence event watcher + exhaustion/kill trackers (v5.74 rewrite) ------------
do
    local rs = game:GetService("ReplicatedStorage")
    local cr = rs:FindFirstChild("CombatRemotes")
    if not cr then return end

    local function connect(name, key, fn)
        local remote = cr:FindFirstChild(name)
        if remote and remote.IsA and remote:IsA("RemoteEvent") then
            S.conns[key] = remote.OnClientEvent:Connect(fn)
        end
    end

    connect("ResurgenceStatus", "resurgence_status", function(...)
        local args = { ... }
        if type(args[1]) == "table" then
            if type(args[1].Remaining) == "number" then S.resurgence_alive = args[1].Remaining end
            if args[1].Phase then S.resurgence_phase = tostring(args[1].Phase) end
        elseif type(args[1]) == "string" then
            S.resurgence_status = args[1]:upper()
            S.resurgence_active = S.resurgence_status ~= "WAITING" and S.resurgence_status ~= "ENDED"
        end
        if type(args[2]) == "number" then S.resurgence_alive = args[2] end
    end)

    connect("ResurgencePhaseChanged", "resurgence_phase", function(...)
        local first = select(1, ...)
        if type(first) == "string" then S.resurgence_phase = first end
    end)

    connect("ResurgenceIntro", "resurgence_intro", function()
        S.resurgence_active = true
        S.resurgence_status = "STARTING"
    end)

    connect("ResurgenceEnded", "resurgence_ended", function()
        S.resurgence_active = false
        S.resurgence_status = "ENDED"
        S.last_resurgence_end = tick()
    end)

    connect("ResurgencePlayerGhosted", "resurgence_ghost", function(...)
        local first = select(1, ...)
        if type(first) == "number" then S.resurgence_alive = first end
    end)

    -- authoritative live phase attribute
    pcall(function()
        local function sync_phase()
            local ph = rs:GetAttribute("ResurgencePhase")
            if ph ~= nil then
                S.resurgence_phase = tostring(ph)
                local up = tostring(ph):upper()
                S.resurgence_active = up ~= "IDLE" and up ~= "DORMANT" and up ~= "RESET"
            end
        end
        sync_phase()
        S.conns.resurgence_attr = rs:GetAttributeChangedSignal("ResurgencePhase"):Connect(sync_phase)
    end)

    connect("ExhaustionChanged", "my_exhaustion", function(val)
        if type(val) == "number" then S.my_exhaustion = val end
    end)

    connect("EnemyExhaustionChanged", "enemy_exhaustion", function(...)
        local args = { ... }
        local name, val
        local t1 = typeof and typeof(args[1]) or type(args[1])
        if t1 == "Instance" and args[1]:IsA("Player") then
            name, val = args[1].Name, args[2]
        elseif type(args[1]) == "string" and type(args[2]) == "number" then
            name, val = args[1], args[2]
        elseif t1 == "Instance" and args[1]:IsA("Model") then
            name, val = args[1].Name, args[2]
        end
        if name and type(val) == "number" then S.enemy_exhaustion[name] = val end
    end)

    connect("PlayerKilled", "kill_track", function()
        S.server_kills = (S.server_kills or 0) + 1
    end)
end

------------ mobile menu builder (landscape, touch-first, 3 tabs) ------------
local function build_mobile_menu()
    local old = gui_parent:FindFirstChild("RMenu")
    if old then old:Destroy() end

    local gui = Instance.new("ScreenGui")
    gui.Name = "RMenu"; gui.ResetOnSpawn = false
    gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
    gui.DisplayOrder = 999; gui.Parent = gui_parent
    menu_gui = gui

    -- mobile helpers (touch-sized, iOS-style)
    local function mob_section(parent, title, order)
        local f = Instance.new("Frame")
        f.Size = UDim2.new(1, -8, 0, 28); f.Position = UDim2.new(0, 4, 0, 0)
        f.BackgroundColor3 = T.low; f.BorderSizePixel = 0
        f.LayoutOrder = order; f.Parent = parent
        Instance.new("UICorner", f).CornerRadius = UDim.new(0, 6)
        local ss = Instance.new("UIStroke"); ss.Color = T.rim; ss.Thickness = 1; ss.Parent = f
        local l = Instance.new("TextLabel")
        l.Size = UDim2.new(1, -16, 1, 0); l.Position = UDim2.new(0, 8, 0, 0)
        l.BackgroundTransparency = 1; l.Text = title
        l.TextColor3 = T.muted; l.TextSize = 11; l.Font = Enum.Font.GothamBold
        l.TextXAlignment = Enum.TextXAlignment.Left
        l.TextStrokeColor3 = Color3.new(0,0,0); l.TextStrokeTransparency = 0.3
        l.Parent = f
        return f
    end

    local function mob_toggle(parent, label, default, order, on_change, sub)
        local row = Instance.new("Frame")
        row.Size = UDim2.new(1, 0, 0, 40); row.BackgroundTransparency = 1
        row.LayoutOrder = order; row.Parent = parent
        local x0 = sub and 26 or 12
        if sub then
            local rail = Instance.new("Frame")
            rail.Size = UDim2.new(0, 2, 0, 22); rail.Position = UDim2.new(0, 12, 0.5, -11)
            rail.BackgroundColor3 = T.rim; rail.BorderSizePixel = 0; rail.Parent = row
        end
        local lbl = Instance.new("TextLabel")
        lbl.Size = UDim2.new(1, -(x0 + 56), 1, 0); lbl.Position = UDim2.new(0, x0, 0, 0)
        lbl.BackgroundTransparency = 1; lbl.Text = label
        lbl.TextColor3 = sub and T.sec or T.text; lbl.TextSize = sub and 12 or 13; lbl.Font = Enum.Font.Gotham
        lbl.TextXAlignment = Enum.TextXAlignment.Left
        lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
        lbl.Parent = row
        -- ios-style switch track
        local track = Instance.new("Frame")
        track.Size = UDim2.new(0, 44, 0, 24); track.Position = UDim2.new(1, -56, 0.5, -12)
        track.BorderSizePixel = 0; track.Parent = row
        Instance.new("UICorner", track).CornerRadius = UDim.new(0, 12)
        local thumb = Instance.new("Frame")
        thumb.Size = UDim2.new(0, 20, 0, 20); thumb.BorderSizePixel = 0; thumb.Parent = track
        Instance.new("UICorner", thumb).CornerRadius = UDim.new(0, 10)
        thumb.BackgroundColor3 = Color3.new(1, 1, 1)
        local enabled = default
        local function refresh()
            track.BackgroundColor3 = enabled and T.pos or T.well
            thumb.Position = enabled and UDim2.new(0, 22, 0, 2) or UDim2.new(0, 2, 0, 2)
        end
        refresh()
        local btn = Instance.new("TextButton")
        btn.Size = UDim2.new(1, 0, 1, 0); btn.BackgroundTransparency = 1; btn.Text = ""
        btn.Parent = row
        btn.MouseButton1Click:Connect(function()
            enabled = not enabled; refresh()
            if on_change then on_change(enabled) end
            pcall(save_config, C)
        end)
        return row
    end

    local function mob_slider(parent, label, min_v, max_v, step, default, order, fmt_fn, on_change, sub)
        local row = Instance.new("Frame")
        row.Size = UDim2.new(1, 0, 0, 52); row.BackgroundTransparency = 1
        row.LayoutOrder = order; row.Parent = parent
        local x0 = sub and 26 or 12
        if sub then
            local rail = Instance.new("Frame")
            rail.Size = UDim2.new(0, 2, 0, 26); rail.Position = UDim2.new(0, 12, 0, 4)
            rail.BackgroundColor3 = T.rim; rail.BorderSizePixel = 0; rail.Parent = row
        end
        local lbl = Instance.new("TextLabel")
        lbl.Size = UDim2.new(0.6, -x0, 0, 20); lbl.Position = UDim2.new(0, x0, 0, 2)
        lbl.BackgroundTransparency = 1; lbl.Text = label
        lbl.TextColor3 = T.muted; lbl.TextSize = 12; lbl.Font = Enum.Font.Gotham
        lbl.TextXAlignment = Enum.TextXAlignment.Left
        lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
        lbl.Parent = row
        local vl = Instance.new("TextLabel")
        vl.Size = UDim2.new(0.4, -12, 0, 20); vl.Position = UDim2.new(0.6, 0, 0, 2)
        vl.BackgroundTransparency = 1; vl.TextColor3 = T.text
        vl.TextSize = 12; vl.Font = Enum.Font.GothamBold
        vl.TextXAlignment = Enum.TextXAlignment.Right
        vl.TextStrokeColor3 = Color3.new(0,0,0); vl.TextStrokeTransparency = 0.3
        vl.Parent = row
        local strack = Instance.new("Frame")
        strack.Size = UDim2.new(1, -(x0 + 12), 0, 8); strack.Position = UDim2.new(0, x0, 0, 30)
        strack.BackgroundColor3 = T.well; strack.BorderSizePixel = 0; strack.Parent = row
        Instance.new("UICorner", strack).CornerRadius = UDim.new(0, 4)
        local sts = Instance.new("UIStroke"); sts.Color = T.rim; sts.Thickness = 1; sts.Parent = strack
        local sfill = Instance.new("Frame")
        sfill.BackgroundColor3 = T.muted; sfill.BorderSizePixel = 0; sfill.Parent = strack
        Instance.new("UICorner", sfill).CornerRadius = UDim.new(0, 3)
        local value = default
        local function snap(v) return math.floor(v / step + 0.5) * step end
        local function set(v)
            value = math.clamp(snap(v), min_v, max_v)
            sfill.Size = UDim2.new((value - min_v) / (max_v - min_v), 0, 1, 0)
            vl.Text = fmt_fn and fmt_fn(value) or tostring(value)
            if on_change then on_change(value) end
        end
        local hit = Instance.new("TextButton")
        hit.Size = UDim2.new(1, -(x0 + 4), 0, 28); hit.Position = UDim2.new(0, x0 - 4, 0, 22)
        hit.BackgroundTransparency = 1; hit.Text = ""; hit.Parent = row
        local function on_input(input)
            set(min_v + (max_v - min_v) * math.clamp(
                (input.Position.X - strack.AbsolutePosition.X) / strack.AbsoluteSize.X, 0, 1))
        end
        hit.InputBegan:Connect(function(input)
            if input.UserInputType == Enum.UserInputType.Touch or
               input.UserInputType == Enum.UserInputType.MouseButton1 then
                drag_track = strack; drag_fn = on_input; on_input(input)
            end
        end)
        set(default)
        return row
    end

    local function mob_color(parent, label, default, order, on_change)
        local row = Instance.new("Frame")
        row.Size = UDim2.new(1, 0, 0, 40); row.BackgroundTransparency = 1
        row.LayoutOrder = order; row.Parent = parent
        local lbl = Instance.new("TextLabel")
        lbl.Size = UDim2.new(1, -80, 1, 0); lbl.Position = UDim2.new(0, 12, 0, 0)
        lbl.BackgroundTransparency = 1; lbl.Text = label
        lbl.TextColor3 = T.text; lbl.TextSize = 13; lbl.Font = Enum.Font.Gotham
        lbl.TextXAlignment = Enum.TextXAlignment.Left
        lbl.TextStrokeColor3 = Color3.new(0,0,0); lbl.TextStrokeTransparency = 0.3
        lbl.Parent = row
        local swatch = Instance.new("Frame")
        swatch.Size = UDim2.new(0, 28, 0, 28); swatch.Position = UDim2.new(1, -68, 0.5, -14)
        swatch.BackgroundColor3 = default; swatch.BorderSizePixel = 0; swatch.Parent = row
        Instance.new("UICorner", swatch).CornerRadius = UDim.new(0, 6)
        local sws = Instance.new("UIStroke"); sws.Color = T.rim; sws.Thickness = 1; sws.Parent = swatch
        local name_lbl = Instance.new("TextLabel")
        name_lbl.Size = UDim2.new(0, 36, 1, 0); name_lbl.Position = UDim2.new(1, -36, 0, 0)
        name_lbl.BackgroundTransparency = 1; name_lbl.TextColor3 = T.sec
        name_lbl.TextSize = 11; name_lbl.Font = Enum.Font.Gotham
        name_lbl.TextXAlignment = Enum.TextXAlignment.Left
        name_lbl.TextStrokeColor3 = Color3.new(0,0,0); name_lbl.TextStrokeTransparency = 0.3
        name_lbl.Parent = row
        local idx = 1
        for i, p in ipairs(COLOR_PRESETS) do
            if math.abs(p[2].R - default.R) < 0.02 and math.abs(p[2].G - default.G) < 0.02
               and math.abs(p[2].B - default.B) < 0.02 then
                idx = i; break
            end
        end
        name_lbl.Text = COLOR_PRESETS[idx][1]
        local btn = Instance.new("TextButton")
        btn.Size = UDim2.new(0, 72, 1, 0); btn.Position = UDim2.new(1, -72, 0, 0)
        btn.BackgroundTransparency = 1; btn.Text = ""; btn.Parent = row
        btn.MouseButton1Click:Connect(function()
            idx = idx % #COLOR_PRESETS + 1
            swatch.BackgroundColor3 = COLOR_PRESETS[idx][2]
            name_lbl.Text = COLOR_PRESETS[idx][1]
            if on_change then on_change(COLOR_PRESETS[idx][2]) end
        end)
        return row
    end

    local function mob_button(parent, label, order, color, on_click)
        local row = Instance.new("Frame")
        row.Size = UDim2.new(1, 0, 0, 44); row.BackgroundTransparency = 1
        row.LayoutOrder = order; row.Parent = parent
        local b = Instance.new("TextButton")
        b.Size = UDim2.new(1, -24, 0, 38); b.Position = UDim2.new(0, 12, 0, 3)
        b.BackgroundColor3 = T.well; b.BorderSizePixel = 0
        b.Text = label; b.TextColor3 = color or T.text
        b.TextSize = 13; b.Font = Enum.Font.GothamBold
        b.TextStrokeColor3 = Color3.new(0,0,0); b.TextStrokeTransparency = 0.3
        b.Parent = row
        Instance.new("UICorner", b).CornerRadius = UDim.new(0, 8)
        local bs = Instance.new("UIStroke"); bs.Color = T.rim; bs.Thickness = 1; bs.Parent = b
        if color == T.neg then bs.Color = T.neg end
        b.MouseButton1Click:Connect(function() if on_click then on_click() end end)
        return row
    end

    local function mob_info(parent, text, order, color)
        local l = Instance.new("TextLabel")
        l.Size = UDim2.new(1, 0, 0, 22); l.BackgroundTransparency = 1
        l.Text = "   " .. text; l.TextColor3 = color or T.sec
        l.TextSize = 11; l.Font = Enum.Font.Gotham
        l.TextXAlignment = Enum.TextXAlignment.Left
        l.TextStrokeColor3 = Color3.new(0,0,0); l.TextStrokeTransparency = 0.3
        l.LayoutOrder = order; l.Parent = parent
        return l
    end

    -- fab button (bottom-left, above joystick area)
    local fab = Instance.new("ImageButton")
    fab.Size = UDim2.new(0, 46, 0, 46)
    fab.Position = UDim2.new(0, 12, 1, -120)
    fab.BackgroundColor3 = Color3.fromRGB(15, 15, 15)
    fab.BackgroundTransparency = 0.12; fab.BorderSizePixel = 0
    fab.AutoButtonColor = false
    fab.Parent = gui
    Instance.new("UICorner", fab).CornerRadius = UDim.new(0, 12)
    local fabs = Instance.new("UIStroke"); fabs.Color = T.rim; fabs.Thickness = 1; fabs.Parent = fab
    if VNY_LOGO_ASSET then
        fab.Image = VNY_LOGO_ASSET; fab.ScaleType = Enum.ScaleType.Fit
    else
        fab.Image = ""
        local fl = Instance.new("TextLabel")
        fl.Size = UDim2.new(1, 0, 1, 0); fl.BackgroundTransparency = 1
        fl.Text = "VNY"; fl.TextColor3 = T.text
        fl.TextSize = 11; fl.Font = Enum.Font.GothamBlack
        fl.TextStrokeColor3 = Color3.new(0,0,0); fl.TextStrokeTransparency = 0.2
        fl.Parent = fab
    end

    -- overlay (full screen tap-to-close)
    local overlay = Instance.new("TextButton")
    overlay.Size = UDim2.new(1, 0, 1, 0)
    overlay.BackgroundColor3 = Color3.new(0, 0, 0); overlay.BackgroundTransparency = 0.4
    overlay.BorderSizePixel = 0; overlay.Text = ""; overlay.AutoButtonColor = false
    overlay.Visible = false; overlay.ZIndex = 2
    overlay.Parent = gui

    -- panel (right side)
    local panel_w = 360
    local panel = Instance.new("Frame")
    panel.Size = UDim2.new(0, panel_w, 1, -16)
    panel.Position = UDim2.new(1, -panel_w - 8, 0, 8)
    panel.BackgroundColor3 = T.window; panel.BorderSizePixel = 0
    panel.ClipsDescendants = true; panel.Visible = false; panel.ZIndex = 3
    panel.Parent = gui
    Instance.new("UICorner", panel).CornerRadius = UDim.new(0, 14)
    local pstroke = Instance.new("UIStroke"); pstroke.Color = T.rim; pstroke.Thickness = 1; pstroke.Parent = panel
    menu_frame = panel

    -- title bar
    local title_h = 38
    local tb = Instance.new("Frame")
    tb.Size = UDim2.new(1, 0, 0, title_h)
    tb.BackgroundColor3 = Color3.fromRGB(10, 10, 10)
    tb.BorderSizePixel = 0; tb.ZIndex = 4; tb.Parent = panel
    local lo = 10
    if VNY_LOGO_ASSET then
        local limg = Instance.new("ImageLabel")
        limg.Size = UDim2.new(0, 22, 0, 18); limg.Position = UDim2.new(0, 10, 0.5, -9)
        limg.BackgroundTransparency = 1; limg.Image = VNY_LOGO_ASSET
        limg.ScaleType = Enum.ScaleType.Fit; limg.ZIndex = 4; limg.Parent = tb
        lo = 36
    end
    local vm = Instance.new("TextLabel")
    vm.Size = UDim2.new(0, 36, 1, 0); vm.Position = UDim2.new(0, lo, 0, 0)
    vm.BackgroundTransparency = 1; vm.Text = "VNY"
    vm.TextColor3 = T.text; vm.TextSize = 14; vm.Font = Enum.Font.GothamBlack
    vm.TextXAlignment = Enum.TextXAlignment.Left
    vm.TextStrokeColor3 = Color3.new(0,0,0); vm.TextStrokeTransparency = 0.2
    vm.ZIndex = 4; vm.Parent = tb
    local bsep = Instance.new("TextLabel")
    bsep.Size = UDim2.new(0, 10, 1, 0); bsep.Position = UDim2.new(0, lo + 38, 0, 0)
    bsep.BackgroundTransparency = 1; bsep.Text = "//"
    bsep.TextColor3 = T.rim; bsep.TextSize = 12; bsep.Font = Enum.Font.GothamBold
    bsep.TextXAlignment = Enum.TextXAlignment.Left
    bsep.TextStrokeColor3 = Color3.new(0,0,0); bsep.TextStrokeTransparency = 0.3
    bsep.ZIndex = 4; bsep.Parent = tb
    local bn = Instance.new("TextLabel")
    bn.Size = UDim2.new(0, 60, 1, 0); bn.Position = UDim2.new(0, lo + 52, 0, 0)
    bn.BackgroundTransparency = 1; bn.Text = "remnant"
    bn.TextColor3 = T.sec; bn.TextSize = 12; bn.Font = Enum.Font.Gotham
    bn.TextXAlignment = Enum.TextXAlignment.Left
    bn.TextStrokeColor3 = Color3.new(0,0,0); bn.TextStrokeTransparency = 0.3
    bn.ZIndex = 4; bn.Parent = tb
    -- close X
    local cls = Instance.new("TextButton")
    cls.Size = UDim2.new(0, 34, 0, 34); cls.Position = UDim2.new(1, -38, 0.5, -17)
    cls.BackgroundTransparency = 1; cls.Text = "×"
    cls.TextColor3 = T.muted; cls.TextSize = 22; cls.Font = Enum.Font.GothamBold
    cls.TextStrokeColor3 = Color3.new(0,0,0); cls.TextStrokeTransparency = 0.3
    cls.ZIndex = 4; cls.Parent = tb
    local tsep = Instance.new("Frame")
    tsep.Size = UDim2.new(1, 0, 0, 1); tsep.Position = UDim2.new(0, 0, 1, -1)
    tsep.BackgroundColor3 = T.rim; tsep.BorderSizePixel = 0; tsep.ZIndex = 4; tsep.Parent = tb

    -- tab bar
    local tab_h = 36
    local tbar = Instance.new("Frame")
    tbar.Size = UDim2.new(1, 0, 0, tab_h)
    tbar.Position = UDim2.new(0, 0, 0, title_h)
    tbar.BackgroundColor3 = T.top; tbar.BorderSizePixel = 0; tbar.ZIndex = 4; tbar.Parent = panel
    local tab_names = {"combat", "visual", "skins", "config"}
    local btns, m_pages, inds = {}, {}, {}
    for i, name in ipairs(tab_names) do
        local tb_btn = Instance.new("TextButton")
        tb_btn.Size = UDim2.new(1 / #tab_names, 0, 1, 0)
        tb_btn.Position = UDim2.new((i - 1) / #tab_names, 0, 0, 0)
        tb_btn.BackgroundTransparency = 1; tb_btn.Text = name
        tb_btn.TextSize = 13; tb_btn.Font = i == 1 and Enum.Font.GothamBold or Enum.Font.Gotham
        tb_btn.TextColor3 = i == 1 and T.text or T.muted
        tb_btn.TextStrokeColor3 = Color3.new(0,0,0); tb_btn.TextStrokeTransparency = 0.3
        tb_btn.ZIndex = 4; tb_btn.Parent = tbar; btns[i] = tb_btn
        local ind = Instance.new("Frame")
        ind.Size = UDim2.new(0.5, 0, 0, 2); ind.Position = UDim2.new(0.25, 0, 1, -2)
        ind.BackgroundColor3 = T.accent; ind.BorderSizePixel = 0
        ind.Visible = i == 1; ind.ZIndex = 4; ind.Parent = tb_btn; inds[i] = ind
        -- scrolling content frame
        local pg = Instance.new("ScrollingFrame")
        pg.Size = UDim2.new(1, 0, 1, -(title_h + tab_h + 26))
        pg.Position = UDim2.new(0, 0, 0, title_h + tab_h)
        pg.BackgroundTransparency = 1; pg.BorderSizePixel = 0
        pg.ScrollBarThickness = 3; pg.ScrollBarImageColor3 = T.rim
        pg.CanvasSize = UDim2.new(0, 0, 0, 0)
        pg.AutomaticCanvasSize = Enum.AutomaticSize.Y
        pg.Visible = i == 1; pg.ZIndex = 3; pg.Parent = panel
        local lay = Instance.new("UIListLayout")
        lay.SortOrder = Enum.SortOrder.LayoutOrder
        lay.Padding = UDim.new(0, 2); lay.Parent = pg
        m_pages[i] = pg
        tb_btn.MouseButton1Click:Connect(function()
            for j = 1, #tab_names do
                btns[j].TextColor3 = j == i and T.text or T.muted
                btns[j].Font = j == i and Enum.Font.GothamBold or Enum.Font.Gotham
                inds[j].Visible = j == i; m_pages[j].Visible = j == i
            end
        end)
    end

    -- status bar
    local sb = Instance.new("Frame")
    sb.Size = UDim2.new(1, 0, 0, 26); sb.Position = UDim2.new(0, 0, 1, -26)
    sb.BackgroundColor3 = Color3.new(0,0,0); sb.BackgroundTransparency = 0.4
    sb.BorderSizePixel = 0; sb.ZIndex = 4; sb.Parent = panel
    local st_lbl = Instance.new("TextLabel")
    st_lbl.Name = "S"; st_lbl.Size = UDim2.new(1, -16, 1, 0)
    st_lbl.Position = UDim2.new(0, 8, 0, 0); st_lbl.BackgroundTransparency = 1
    st_lbl.TextColor3 = T.muted; st_lbl.TextSize = 10; st_lbl.Font = Enum.Font.Gotham
    st_lbl.TextXAlignment = Enum.TextXAlignment.Left; st_lbl.RichText = true
    st_lbl.TextStrokeColor3 = Color3.new(0,0,0); st_lbl.TextStrokeTransparency = 0.3
    st_lbl.ZIndex = 4; st_lbl.Parent = sb

    ---------- combat tab ----------
    local cp = m_pages[1]
    mob_section(cp, "parry", 0)
    local m_parry_subs = {}
    local function m_parry_show(v) for _, r in ipairs(m_parry_subs) do r.Visible = v end end
    local function m_add_sub(list, row, parent_visible)
        row.Visible = parent_visible
        list[#list + 1] = row
        return row
    end
    mob_toggle(cp, "enabled", C.parry_on, 1, function(v)
        C.parry_on = v
        if not v and G.down then force_release_block() end
        m_parry_show(v)
    end)
    m_add_sub(m_parry_subs, mob_toggle(cp, "npc auto parry", C.npc_parry, 2, function(v) C.npc_parry = v end, true), C.parry_on)
    m_add_sub(m_parry_subs, mob_toggle(cp, "zombie auto parry", C.zombie_parry, 3, function(v) C.zombie_parry = v end, true), C.parry_on)

    mob_section(cp, "dodge", 10)
    local m_dodge_subs = {}
    local m_guard_row
    local function m_dodge_show(v)
        for _, r in ipairs(m_dodge_subs) do r.Visible = v end
        if m_guard_row then m_guard_row.Visible = v and C.guard_dodge end
    end
    mob_toggle(cp, "enabled", C.dodge_on, 11, function(v) C.dodge_on = v; m_dodge_show(v) end)
    m_add_sub(m_dodge_subs, mob_toggle(cp, "guard-dodge", C.guard_dodge, 12, function(v)
        C.guard_dodge = v
        if m_guard_row then m_guard_row.Visible = C.dodge_on and v end
    end, true), C.dodge_on)
    m_guard_row = mob_slider(cp, "guard threshold", 50, 100, 5, C.guard_dodge_pct, 13,
        function(v) return fmt("%d%%", v) end,
        function(v) C.guard_dodge_pct = v end, true)
    m_guard_row.Visible = C.dodge_on and C.guard_dodge

    mob_section(cp, "counter", 20)
    local m_counter_subs = {}
    local function m_counter_show(v) for _, r in ipairs(m_counter_subs) do r.Visible = v end end
    mob_toggle(cp, "auto counter-attack", C.auto_counter, 21, function(v)
        C.auto_counter = v
        S.counter_locked = not v
        m_counter_show(v)
        if not v and S.cancel_counter then S.cancel_counter() end
    end)
    m_add_sub(m_counter_subs, mob_toggle(cp, "smart mode", C.smart_counter, 22, function(v) C.smart_counter = v end, true), C.auto_counter)
    m_add_sub(m_counter_subs, mob_toggle(cp, "fast strike only", C.fast_strike, 23, function(v) C.fast_strike = v end, true), C.auto_counter)

    mob_section(cp, "style", 30)
    mob_toggle(cp, "auto unsheathe", C.auto_unsheathe, 31, function(v) C.auto_unsheathe = v end)
    mob_toggle(cp, "smooth face enemy", C.face_enemy, 32, function(v) C.face_enemy = v end)
    mob_toggle(cp, "instant face enemy", C.instant_face, 33, function(v) C.instant_face = v end)
    mob_toggle(cp, "anti-feint", C.anti_feint, 34, function(v) C.anti_feint = v end)
    mob_toggle(cp, "combo predict", C.combo_predict, 35, function(v) C.combo_predict = v end)
    mob_toggle(cp, "deflect zone", C.parry_zone, 36, function(v) C.parry_zone = v end)

    mob_section(cp, "social", 40)
    mob_toggle(cp, "skip party members", C.skip_party, 41, function(v) C.skip_party = v end)
    mob_toggle(cp, "skip clan members", C.skip_clan, 42, function(v) C.skip_clan = v end)

    ---------- visual tab ----------
    local vp = m_pages[2]
    mob_section(vp, "entities", 0)
    local m_esp_subs = {}
    local function m_esp_show(v) for _, r in ipairs(m_esp_subs) do r.Visible = v end end
    mob_toggle(vp, "esp enabled", C.esp_on, 1, function(v) C.esp_on = v; m_esp_show(v) end)
    m_add_sub(m_esp_subs, mob_toggle(vp, "players", C.esp_players, 2, function(v) C.esp_players = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "npcs", C.esp_npcs, 3, function(v) C.esp_npcs = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "fragments", C.esp_frags, 4, function(v) C.esp_frags = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "lore scraps", C.esp_lore, 5, function(v) C.esp_lore = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "weapon name", C.esp_weapon, 6, function(v) C.esp_weapon = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "health bars", C.esp_hp, 7, function(v) C.esp_hp = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "distance", C.esp_dist, 8, function(v) C.esp_dist = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "posture ESP", C.esp_exhaustion, 9, function(v) C.esp_exhaustion = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_toggle(vp, "weapon matchup", C.matchup_overlay, 10, function(v) C.matchup_overlay = v end, true), C.esp_on)
    m_add_sub(m_esp_subs, mob_slider(vp, "scan range", 10, 60, 5, C.scan_range, 11,
        function(v) return fmt("%dm", v) end,
        function(v) C.scan_range = v end, true), C.esp_on)

    mob_section(vp, "colors", 20)
    mob_color(vp, "player", C.col_player, 21, function(v) C.col_player = v end)
    mob_color(vp, "npc", C.col_npc, 22, function(v) C.col_npc = v end)
    mob_color(vp, "fragment", C.col_frag, 23, function(v) C.col_frag = v end)
    mob_color(vp, "lore scrap", C.col_lore, 24, function(v) C.col_lore = v end)
    mob_color(vp, "ally", C.col_ally, 25, function(v) C.col_ally = v end)

    mob_section(vp, "highlight", 30)
    mob_slider(vp, "fill opacity", 0, 100, 5, math.floor((1 - C.hl_fill) * 100), 31,
        function(v) return fmt("%d%%", v) end,
        function(v) C.hl_fill = 1 - (v / 100) end)
    mob_slider(vp, "outline opacity", 0, 100, 5, math.floor((1 - C.hl_outline) * 100), 32,
        function(v) return fmt("%d%%", v) end,
        function(v) C.hl_outline = 1 - (v / 100) end)
    mob_slider(vp, "esp range", 20, 500, 10, C.esp_range, 33,
        function(v) return fmt("%dm", v) end,
        function(v) C.esp_range = v end)
    mob_toggle(vp, "parry flash", C.parry_visual, 34, function(v) C.parry_visual = v; S.sync_parry_visual() end)

    ---------- skins tab ----------
    local skp = m_pages[3]
    mob_section(skp, "skins (visual)", 0)
    mob_toggle(skp, "visual skin changer", C.skin_changer, 1, function(v)
        C.skin_changer = v
        if not v then
            for k in pairs(_vny_extras.skin_pick) do _vny_extras.skin_pick[k] = nil end
            _vny_extras.skin_restore = true
        end
    end)
    mob_info(skp, "tap a weapon to open its skins (visual only)", 2, T.muted)
    _vny_extras.build_skin_accordion(skp, 10, true)

    ---------- config tab ----------
    local cfp = m_pages[4]
    mob_section(cfp, "hud", 0)
    mob_toggle(cfp, "feature list visible", C.hud_visible, 1, function(v) C.hud_visible = v end)
    mob_toggle(cfp, "pit info visible", C.arena_hud_visible, 2, function(v) C.arena_hud_visible = v end)
    mob_slider(cfp, "hud text size", 8, 18, 1, C.hud_scale, 3,
        function(v) return fmt("%dpx", v) end,
        function(v) C.hud_scale = v; if build_hud then task.defer(build_hud) end end)

    mob_section(cfp, "automation", 10)
    mob_toggle(cfp, "auto collect fragments", C.auto_collect, 11, function(v) C.auto_collect = v end)
    mob_toggle(cfp, "ignore fragment weight", C.ignore_fragment_weight, 14, function(v)
        C.ignore_fragment_weight = v
        if apply_ignore_fragment_weight then apply_ignore_fragment_weight() end
    end)
    mob_toggle(cfp, "no fall stun", C.no_fall_stun, 12, function(v) C.no_fall_stun = v end)
    mob_toggle(cfp, "faster weapon draw", C.fast_draw, 13, function(v) C.fast_draw = v end)

    mob_section(cfp, "resurgence", 20)
    local m_res_txt = Instance.new("TextLabel")
    m_res_txt.Size = UDim2.new(1, -24, 0, 230)
    m_res_txt.Position = UDim2.new(0, 12, 0, 0)
    m_res_txt.BackgroundTransparency = 1; m_res_txt.Text = "   reading server state..."
    m_res_txt.TextColor3 = T.sec; m_res_txt.TextSize = 11; m_res_txt.Font = Enum.Font.Gotham
    m_res_txt.TextWrapped = true; m_res_txt.TextXAlignment = Enum.TextXAlignment.Left
    m_res_txt.LayoutOrder = 21; m_res_txt.Parent = cfp
    task.spawn(function()
        while m_res_txt and m_res_txt.Parent and S.running do
            local ok, lines, state, color = pcall(get_resurgence_lines)
            if ok and type(lines) == "table" then
                local out = {}
                for i = 1, #lines do if lines[i] and lines[i] ~= "" then out[#out + 1] = lines[i] end end
                m_res_txt.Text = "[" .. tostring(state) .. "]\n" .. table.concat(out, "\n")
                m_res_txt.TextColor3 = color or T.sec
            end
            task.wait(1)
        end
    end)
    mob_section(cfp, "info", 25)
    mob_info(cfp, "v5.80 - VNY // remnant", 26, T.muted)
    mob_info(cfp, "native mobile input (InputDispatcher)", 27)

    mob_section(cfp, "config", 30)
    mob_button(cfp, "SAVE CONFIG", 31, T.pos, function()
        local ok = save_config(C)
        dbg(ok and "config saved" or "save failed")
    end)
    mob_button(cfp, "LOAD CONFIG", 32, T.muted, function()
        local loaded = load_config()
        if loaded then
            for k, v in pairs(loaded) do
                if DEFAULT_CFG[k] ~= nil then C[k] = v end
            end
            S.counter_locked = (C.auto_counter ~= true)
            if S.counter_locked and S.cancel_counter then S.cancel_counter() end
            dbg("config loaded"); task.defer(build_mobile_menu)
        else dbg("no saved config found") end
    end)
    mob_button(cfp, "RESET DEFAULTS", 33, T.warn, function()
        for k, v in pairs(DEFAULT_CFG) do
            if type(v) == "table" and #v == 3 then
                C[k] = Color3.fromRGB(v[1], v[2], v[3])
            else C[k] = v end
        end
        S.counter_locked = (C.auto_counter ~= true)
        dbg("reset to defaults"); task.defer(build_mobile_menu)
    end)
    mob_button(cfp, "UNHOOK", 34, T.neg, unhook)

    ---------- toggle logic ----------
    local function toggle_mob_menu()
        S.menu_open = not S.menu_open
        panel.Visible = S.menu_open
        overlay.Visible = S.menu_open
        fab.Visible = not S.menu_open
    end
    fab.MouseButton1Click:Connect(toggle_mob_menu)
    overlay.MouseButton1Click:Connect(toggle_mob_menu)
    cls.MouseButton1Click:Connect(toggle_mob_menu)

    -- touch drag for sliders
    S.conns.mob_drag = UIS.InputChanged:Connect(function(input)
        if drag_track and (input.UserInputType == Enum.UserInputType.Touch or
           input.UserInputType == Enum.UserInputType.MouseMovement) then
            if drag_fn then drag_fn(input) end
        end
    end)
    S.conns.mob_drag_end = UIS.InputEnded:Connect(function(input)
        if input.UserInputType == Enum.UserInputType.Touch or
           input.UserInputType == Enum.UserInputType.MouseButton1 then
            drag_track = nil; drag_fn = nil
        end
    end)

    -- status loop
    local last_st = ""
    task.spawn(function()
        while gui and gui.Parent and S.running do
            local s = sb:FindFirstChild("S")
            if s then
                local mode
                local mi = classify_pit_mode(S.arena_mode)
                local phase = pit_status_suffix()
                if S.in_arena then
                    local label = mi and mi.short or "PIT"
                    local clr = mi and mi.color or "#e5484d"
                    mode = '<font color="'..clr..'">'..label..'</font>'
                    if phase ~= "" then mode = mode .. ' <font color="#d0d0d0">'..phase..'</font>' end
                elseif S.in_arena_building and next(S.arena_fighters) then
                    local label = mi and mi.short or "PIT"
                    local clr = mi and mi.color or "#b5b5b5"
                    mode = '<font color="'..clr..'">'..label..'</font> <font color="#b5b5b5">spectating</font>'
                elseif S.in_arena_building and mi then
                    mode = '<font color="'..mi.color..'">'..mi.short..'</font>'
                else mode = "street" end
                local target = ""
                if S.in_arena and S.arena_opp then
                    local n = 0
                    for _ in pairs(S.arena_fighters) do n = n + 1 end
                    target = " vs " .. S.arena_opp.Name .. (n > 1 and (" +"..(n-1)) or "")
                end
                local txt = fmt('%s%s  |  P:<font color="#ffffff">%d</font> D:%d F:%d  |  %d ent',
                    mode, target, S.parries, S.dodges, S.feints, #S.combat_ents)
                if txt ~= last_st then s.Text = txt; last_st = txt end
            end
            task.wait(0.5)
        end
    end)
end

if _isMobile then
    build_mobile_menu()
else
    build_menu()
end
print("[vny] menu built OK | mobile=" .. tostring(_isMobile))

------------ feature HUD + pit info HUD (v5.74 rewrite) ------------
local hud_pg = LP:FindFirstChild("PlayerGui") or LP:WaitForChild("PlayerGui", 5)
local HUD_GREEN = "#50be55"
local HUD_DEFAULT_DESKTOP = { ref_w = 1920, ref_h = 1080, feat_x = 1592, feat_y = 120, pit_x = 1291, pit_y = -27 }
local HUD_DEFAULT_MOBILE = { feat_x = 8, feat_y = 64, pit_y = 8 }
local HUD_POS = nil
local _gui_inset = Vector2.new(0, 0)
pcall(function() _gui_inset = game:GetService("GuiService"):GetGuiInset() end)

local function make_hud_label(name, parent_gui, scale_key, align, x, y)
    local ts = C[scale_key]
    local shadow = Instance.new("TextLabel")
    shadow.Name = name .. "_Shadow"
    shadow.Size = UDim2.new(0, 300, 0, 200)
    shadow.Position = UDim2.new(0, x + 1, 0, y + 1)
    shadow.BackgroundTransparency = 1
    shadow.TextSize = ts
    shadow.Font = Enum.Font.GothamMedium
    shadow.TextColor3 = Color3.fromRGB(10, 10, 10)
    shadow.TextTransparency = 0.4
    shadow.TextXAlignment = align
    shadow.TextYAlignment = Enum.TextYAlignment.Top
    shadow.TextStrokeTransparency = 1
    shadow.RichText = false
    shadow.ZIndex = 1
    shadow.Parent = parent_gui

    local lbl = Instance.new("TextLabel")
    lbl.Name = name
    lbl.Size = UDim2.new(0, 300, 0, 200)
    lbl.Position = UDim2.new(0, x, 0, y)
    lbl.BackgroundColor3 = Color3.fromRGB(20, 20, 20)
    lbl.BackgroundTransparency = 1
    lbl.TextSize = ts
    lbl.Font = Enum.Font.GothamMedium
    lbl.TextColor3 = Color3.fromRGB(220, 220, 220)
    lbl.TextTransparency = 0
    lbl.TextXAlignment = align
    lbl.TextYAlignment = Enum.TextYAlignment.Top
    lbl.TextStrokeTransparency = 1
    lbl.RichText = true
    lbl.Active = false
    lbl.ZIndex = 2
    lbl.Parent = parent_gui

    lbl.InputChanged:Connect(function(input)
        if input.UserInputType == Enum.UserInputType.MouseWheel and S.menu_open then
            ts = math.clamp(ts + input.Position.Z, 8, 18)
            C[scale_key] = ts
            lbl.TextSize = ts
            shadow.TextSize = ts
            pcall(save_config, C)
        end
    end)
    return lbl, shadow
end

local function set_hud_pos(lbl, shadow, x, y)
    lbl.Position = UDim2.new(0, x, 0, y)
    shadow.Position = UDim2.new(0, x + 1, 0, y + 1)
end

local function attach_dragging(lbl, shadow, x_key, y_key, vp)
    lbl.BackgroundColor3 = Color3.fromRGB(18, 18, 18)
    local dragging, start_pos, start_input = false, nil, nil
    lbl.InputBegan:Connect(function(input)
        if not S.menu_open then return end
        local ut = input.UserInputType
        if ut == Enum.UserInputType.MouseButton1 or ut == Enum.UserInputType.Touch then
            dragging = true
            start_input = Vector2.new(input.Position.X, input.Position.Y)
            start_pos = Vector2.new(lbl.Position.X.Offset, lbl.Position.Y.Offset)
        end
    end)
    UIS.InputChanged:Connect(function(input)
        if not dragging then return end
        local ut = input.UserInputType
        if ut ~= Enum.UserInputType.MouseMovement and ut ~= Enum.UserInputType.Touch then return end
        local nx = math.clamp(math.floor(start_pos.X + (input.Position.X - start_input.X) + 0.5), -300, math.floor(vp.X) + 300)
        local ny = math.clamp(math.floor(start_pos.Y + (input.Position.Y - start_input.Y) + 0.5), -50, math.floor(vp.Y) - 10)
        HUD_POS[x_key] = nx
        HUD_POS[y_key] = ny
        set_hud_pos(lbl, shadow, nx, ny)
    end)
    UIS.InputEnded:Connect(function(input)
        if not dragging then return end
        local ut = input.UserInputType
        if ut == Enum.UserInputType.MouseButton1 or ut == Enum.UserInputType.Touch then dragging = false end
    end)
end

local function feature_lines()
    local lines, plain = {}, {}
    local function add(text, active)
        if active then
            lines[#lines + 1] = '<font color="' .. HUD_GREEN .. '">' .. text .. '</font>'
            plain[#plain + 1] = text
        end
    end
    add("Auto Parry", C.parry_on)
    if C.parry_on then
        add("NPC Parry", C.npc_parry)
        add("Zombie Parry", C.zombie_parry)
    end
    if not C.parry_on then
        lines[#lines + 1] = '<font color="#e5484d">Parry OFF: toggle disabled</font>'
        plain[#plain + 1] = "Parry OFF: toggle disabled"
    elseif S.pvp_safe then
        lines[#lines + 1] = '<font color="#e5a50a">Parry OFF: safe zone</font>'
        plain[#plain + 1] = "Parry OFF: safe zone"
    elseif G and G.input_fail_at and (not G.input_ok_at or G.input_fail_at > G.input_ok_at) then
        lines[#lines + 1] = '<font color="#e5484d">Parry OFF: input unavailable</font>'
        plain[#plain + 1] = "Parry OFF: input unavailable"
    else
        local drawn = true
        pcall(function() drawn = not is_weapon_sheathed() end)
        if not drawn then
            lines[#lines + 1] = '<font color="#e5a50a">Parry OFF: weapon sheathed</font>'
            plain[#plain + 1] = "Parry OFF: weapon sheathed"
        end
    end
    add("Auto Dodge", C.dodge_on)
    add("Auto Unsheathe", C.auto_unsheathe)
    add("Auto Collect", C.auto_collect)
    add("ignore fragment weight", C.ignore_fragment_weight)
    add("Auto Counter", C.auto_counter)
    if C.auto_counter then
        add("Smart Counter", C.smart_counter)
        add("Fast Strike", C.fast_strike)
    end
    add("Face", C.face_enemy)
    add("Instant", C.instant_face)
    add("ESP", C.esp_on)
    add("Anti-Feint", C.anti_feint)
    if C.dodge_on and C.guard_dodge then
        local txt = fmt("Guard-Dodge (%d%%/%d%%)", S.my_exhaustion, C.guard_dodge_pct)
        lines[#lines + 1] = '<font color="' .. HUD_GREEN .. '">' .. txt .. '</font>'
        plain[#plain + 1] = txt
    end
    add("Combo Predict", C.combo_predict)
    if C.esp_on and C.matchup_overlay then
        local wep = S.my_weapon ~= "?" and S.my_weapon or "detecting..."
        local txt = fmt("Weapon: %s", wep)
        lines[#lines + 1] = '<font color="' .. HUD_GREEN .. '">' .. txt .. '</font>'
        plain[#plain + 1] = txt
    end
    add("Skin Changer", C.skin_changer)
    add("No Fall Stun", C.no_fall_stun)
    add("Faster Draw", C.fast_draw)
    local path = G and G.path_good
    local lead = PARRY_LEAD + (S._ping_lead_s or 0) + ((G and G.path_lead_extra) or 0) + (S.lead_bias or 0)
    local vline = string.format("VNY v5.80 | %s | lead %+.0fms | bias %+.0fms", tostring(path or "probe"), lead * 1000, (S.lead_bias or 0) * 1000)
    lines[#lines + 1] = '<font color="#8a8f98">' .. vline .. '</font>'
    plain[#plain + 1] = vline
    return lines, plain
end

local function pit_lines()
    local lines, plain = {}, {}
    local mi = classify_pit_mode(S.arena_mode)
    local phase = pit_status_suffix()
    local in_pit = S.in_arena or S.in_arena_building
    if in_pit then
        if mi then
            lines[#lines + 1] = '<font color="' .. mi.color .. '">' .. mi.full .. '</font>'
            plain[#plain + 1] = mi.full
        elseif S.in_arena_building then
            lines[#lines + 1] = '<font color="#e5484d">Pit</font>'
            plain[#plain + 1] = "Pit"
        end
        if phase ~= "" then
            lines[#lines + 1] = '<font color="#d0d0d0">' .. phase .. '</font>'
            plain[#plain + 1] = phase
        end
        if S.in_arena then
            if S.arena_opp then
                local n = 0
                for _ in pairs(S.arena_fighters) do n = n + 1 end
                local extra = n > 1 and (" +" .. (n - 1)) or ""
                lines[#lines + 1] = '<font color="#e5484d">vs ' .. S.arena_opp.Name .. extra .. '</font>'
                plain[#plain + 1] = "vs " .. S.arena_opp.Name .. extra
            end
        elseif next(S.arena_fighters) then
            local names = {}
            for char in pairs(S.arena_fighters) do
                if char and char.Parent then names[#names + 1] = char.Name end
            end
            if #names >= 2 then
                local extra = #names > 2 and (" +" .. (#names - 2)) or ""
                lines[#lines + 1] = '<font color="#b5b5b5">' .. names[1] .. ' vs ' .. names[2] .. extra .. '</font>'
                plain[#plain + 1] = names[1] .. " vs " .. names[2] .. extra
            elseif #names == 1 then
                lines[#lines + 1] = '<font color="#b5b5b5">' .. names[1] .. ' fighting</font>'
                plain[#plain + 1] = names[1] .. " fighting"
            end
            lines[#lines + 1] = '<font color="#666666">spectating</font>'
            plain[#plain + 1] = "spectating"
        elseif S.in_arena_building then
            lines[#lines + 1] = '<font color="#666666">in pit</font>'
            plain[#plain + 1] = "in pit"
        end
    end
    return lines, plain, in_pit
end

build_hud = function()
    pcall(function() if S.hud_gui then S.hud_gui:Destroy() end end)
    pcall(function() if S.arena_hud_gui then S.arena_hud_gui:Destroy() end end)
    if hud_pg then
        pcall(function()
            local a = hud_pg:FindFirstChild("RHud"); if a then a:Destroy() end
            local b = hud_pg:FindFirstChild("RArenaHud"); if b then b:Destroy() end
        end)
    end
    pcall(function()
        local a = gui_parent:FindFirstChild("RHud"); if a then a:Destroy() end
        local b = gui_parent:FindFirstChild("RArenaHud"); if b then b:Destroy() end
    end)

    local target = hud_pg or gui_parent
    local cam = workspace.CurrentCamera
    local vp = cam and cam.ViewportSize or Vector2.new(1920, 1080)
    if not HUD_POS then
        if _isMobile then
            HUD_POS = {
                feat_x = HUD_DEFAULT_MOBILE.feat_x,
                feat_y = HUD_DEFAULT_MOBILE.feat_y,
                pit_x = math.floor(vp.X / 2 - 150),
                pit_y = HUD_DEFAULT_MOBILE.pit_y,
            }
        else
            HUD_POS = {
                feat_x = math.floor(HUD_DEFAULT_DESKTOP.feat_x * vp.X / HUD_DEFAULT_DESKTOP.ref_w + 0.5),
                feat_y = math.floor(HUD_DEFAULT_DESKTOP.feat_y * vp.Y / HUD_DEFAULT_DESKTOP.ref_h + 0.5),
                pit_x = math.floor(HUD_DEFAULT_DESKTOP.pit_x * vp.X / HUD_DEFAULT_DESKTOP.ref_w + 0.5),
                pit_y = math.floor(HUD_DEFAULT_DESKTOP.pit_y * vp.Y / HUD_DEFAULT_DESKTOP.ref_h + 0.5),
            }
        end
    end

    local feat_gui = Instance.new("ScreenGui")
    feat_gui.Name = "RHud"; feat_gui.ResetOnSpawn = false
    feat_gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
    feat_gui.DisplayOrder = 1000; feat_gui.Enabled = true
    feat_gui.Parent = target
    S.hud_gui = feat_gui
    local feat_lbl, feat_shadow = make_hud_label("Features", feat_gui, "hud_scale", Enum.TextXAlignment.Right, HUD_POS.feat_x, HUD_POS.feat_y)

    local arena_gui = Instance.new("ScreenGui")
    arena_gui.Name = "RArenaHud"; arena_gui.ResetOnSpawn = false
    arena_gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
    arena_gui.DisplayOrder = 1001; arena_gui.Enabled = true
    arena_gui.Parent = target
    S.arena_hud_gui = arena_gui
    local arena_lbl, arena_shadow = make_hud_label("PitInfo", arena_gui, "arena_hud_scale", Enum.TextXAlignment.Center, HUD_POS.pit_x, HUD_POS.pit_y)

    attach_dragging(feat_lbl, feat_shadow, "feat_x", "feat_y", vp)
    attach_dragging(arena_lbl, arena_shadow, "pit_x", "pit_y", vp)

    task.spawn(function()
        while feat_gui and feat_gui.Parent and S.running do
            local on = S.menu_open and true or false
            feat_lbl.Active = on; arena_lbl.Active = on
            feat_lbl.BackgroundTransparency = on and 0.55 or 1
            arena_lbl.BackgroundTransparency = on and 0.55 or 1
            task.wait(0.05)
        end
    end)

    local last_feat_rich = ""
    task.spawn(function()
        while feat_gui and feat_gui.Parent and S.running do
            local ok, err = pcall(function()
                local lines, plain = feature_lines()
                local rich = table.concat(lines, "\n")
                local vis = C.hud_visible and #lines > 0
                if rich ~= last_feat_rich then
                    feat_lbl.Text = rich
                    feat_shadow.Text = table.concat(plain, "\n")
                    last_feat_rich = rich
                end
                feat_lbl.Visible = vis; feat_shadow.Visible = vis
            end)
            if not ok then dbg("feat HUD error: " .. tostring(err)) end
            task.wait(0.5)
        end
    end)

    local last_pit_rich = ""
    task.spawn(function()
        while arena_gui and arena_gui.Parent and S.running do
            local ok, err = pcall(function()
                local lines, plain, in_pit = pit_lines()
                local rich = table.concat(lines, "\n")
                local vis = C.arena_hud_visible and in_pit
                if rich ~= last_pit_rich then
                    arena_lbl.Text = rich
                    arena_shadow.Text = table.concat(plain, "\n")
                    last_pit_rich = rich
                end
                arena_lbl.Visible = vis; arena_shadow.Visible = vis
            end)
            if not ok then dbg("arena HUD error: " .. tostring(err)) end
            task.wait(1.0)
        end
    end)
end

build_hud()

-- expose our unhook so the next execution can cleanly replace this instance
do
    local env = nil
    pcall(function() if type(getgenv) == "function" then env = getgenv() end end)
    if env == nil then env = _G end
    if env ~= nil then
        pcall(function() rawset(env, "_vny_remnant_unhook", unhook) end)
    end
end

-- save current positions on startup so defaults persist
pcall(save_config, C)

local key_str = C.key_menu .. "=menu | " .. C.key_unhook .. "=unhook"
print(fmt("[vny/remnant] v5.80 | %d attacks | 7-layer pistol deflect | v0.2 pit fix | %s", n_atk, key_str))
