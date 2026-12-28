#!/usr/bin/env python3
# language: Python 3.11+, file: setup_server.py
# VNY Discord server builder + bot: verify gate, permissions, seeded texts, slash commands,
# optional Render health server. Texts live in content.json.
# usage:  python setup_server.py              # build/refresh then stay online (bot + verify button)
#         python setup_server.py --setup-only # build and exit
#         python setup_server.py --web        # also serve /health on $PORT (Render)
#         python setup_server.py --plan       # print layout, no token needed

import argparse
import asyncio
import html
import json
import logging
import math
import os
import re
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional

try:
    import discord
    from discord import app_commands
    from discord.ext import commands
except ImportError:
    sys.exit("discord.py missing:  python -m pip install -r requirements.txt")

ROOT = Path(__file__).resolve().parent
CONTENT_PATH = ROOT / "content.json"

ACCENT = 0x4F8DFF
DIM = 0x7E93B8
GREEN = 0x3FB27F
RED = 0xE05252


def load_env(path: Path = ROOT / ".env") -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def load_content() -> dict:
    return json.loads(CONTENT_PATH.read_text(encoding="utf-8"))


def render_text(value: str, content: dict) -> str:
    return value.replace("{key}", content.get("key", "")).replace("{loadstring}", content.get("loadstring", ""))


def parse_colour(value) -> discord.Colour:
    if isinstance(value, int):
        return discord.Colour(value)
    if isinstance(value, str) and value.startswith("#"):
        try:
            return discord.Colour(int(value[1:], 16))
        except ValueError:
            pass
    return discord.Colour(ACCENT)


def build_embed(spec: dict, content: dict) -> discord.Embed:
    embed = discord.Embed(
        title=render_text(spec.get("title", ""), content) or None,
        description=render_text(spec.get("description", ""), content) or None,
        colour=parse_colour(spec.get("color")),
    )
    for field in spec.get("fields", []):
        embed.add_field(
            name=render_text(field.get("name", "\u200b"), content),
            value=render_text(field.get("value", "\u200b"), content),
            inline=bool(field.get("inline", False)),
        )
    if spec.get("footer"):
        embed.set_footer(text=render_text(spec["footer"], content))
    return embed


def plain_name(name: str) -> str:
    return re.sub(r'^[^a-zA-Z0-9]+', '', name).strip()


def find_guild_channel(guild: discord.Guild, key: str):
    for channel in guild.channels:
        if plain_name(channel.name) == key:
            return channel
    return None


def format_uptime(seconds: float) -> str:
    seconds = int(seconds)
    hours, rem = divmod(seconds, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}h {minutes}m"
    if minutes:
        return f"{minutes}m {secs}s"
    return f"{secs}s"


def latency_ms(bot) -> Optional[int]:
    try:
        value = bot.latency
        if value is None or not math.isfinite(value):
            return None
        return round(value * 1000)
    except Exception:
        return None


# ---------------------------------------------------------------- layout spec
ROLE_SPECS = [
    # name, colour, hoist, mentionable, permissions, position (higher = further up)
    ("bots", 0x5C6B82, False, False, dict(administrator=True), 10),
    ("owner", 0x4F8DFF, True, False, dict(administrator=True), 9),
    ("admin", 0x3F6FD8, True, False, dict(administrator=True), 8),
    ("moderator", 0x5E86C4, True, False, dict(
        manage_messages=True, manage_threads=True, kick_members=True, moderate_members=True,
        view_audit_log=True, manage_nicknames=True, deafen_members=True, move_members=True,
        mute_members=True, add_reactions=True, read_message_history=True, view_channel=True,
        send_messages=True, embed_links=True, attach_files=True, send_messages_in_threads=True,
        create_public_threads=True, connect=True, speak=True,
    ), 7),
    ("support", 0x7E9BC0, True, False, dict(
        manage_messages=True, manage_threads=True, add_reactions=True, read_message_history=True,
        view_channel=True, send_messages=True, embed_links=True, attach_files=True,
        send_messages_in_threads=True, create_public_threads=True, connect=True, speak=True,
    ), 6),
    ("contributor", 0x6FA8FF, False, True, dict(), 5),
    ("booster", 0x9C7BFF, False, True, dict(), 4),
    ("remnant", 0xE05252, False, False, dict(), 3),
    ("member", 0xC6D2E6, True, False, dict(
        send_messages=True, send_messages_in_threads=True, create_public_threads=True,
        embed_links=True, attach_files=True, add_reactions=True, read_message_history=True,
        use_external_emojis=True, change_nickname=True, connect=True, speak=True,
    ), 2),
    ("muted", 0x4A4F5A, False, False, dict(), 1),
]

CATEGORY_DISPLAY = {
    "START HERE": "✦ START HERE",
    "VNY": "⟡ VNY",
    "COMMUNITY": "◌ COMMUNITY",
    "SUPPORT": "⟐ SUPPORT",
    "STAFF": "◆ STAFF",
    "LOGS": "⋯ LOGS",
}

CATEGORY_MODE = {
    "START HERE": "lobby",
    "VNY": "readonly",
    "COMMUNITY": "public",
    "SUPPORT": "public",
    "STAFF": "staff",
    "LOGS": "logs",
}

# key, display, kind, category, topic, slowmode, mode, bitrate(or None)
CHANNELS = [
    {"key": "announcements", "name": "📢announcements", "kind": "text", "cat": "START HERE",
     "topic": "server news", "slow": 0, "mode": "announce"},
    {"key": "welcome", "name": "╭welcome", "kind": "text", "cat": "START HERE",
     "topic": "verify to unlock the server", "slow": 0, "mode": "lobby"},
    {"key": "rules", "name": "├rules", "kind": "text", "cat": "START HERE",
     "topic": "how this place works", "slow": 0, "mode": "lobby"},
    {"key": "changelog", "name": "├changelog", "kind": "text", "cat": "START HERE",
     "topic": "updates and new releases", "slow": 0, "mode": "readonly"},
    {"key": "status", "name": "╰status", "kind": "text", "cat": "START HERE",
     "topic": "hub status", "slow": 0, "mode": "readonly"},

    {"key": "script", "name": "📜script", "kind": "text", "cat": "VNY",
     "topic": "latest script access · verified members only", "slow": 0, "mode": "readonly"},
    {"key": "showcase", "name": "🎬showcase", "kind": "text", "cat": "VNY",
     "topic": "clips, edits, montages", "slow": 15, "mode": "public"},
    {"key": "reviews", "name": "⭐reviews", "kind": "text", "cat": "VNY",
     "topic": "share your experience with remnant", "slow": 30, "mode": "public"},
    {"key": "configs", "name": "╭configs", "kind": "text", "cat": "VNY",
     "topic": "share your configs", "slow": 10, "mode": "public"},
    {"key": "suggestions", "name": "├suggestions", "kind": "forum", "cat": "VNY",
     "topic": "one idea per post. say what and why.", "slow": 0, "mode": "forum"},
    {"key": "bugs", "name": "╰bugs", "kind": "forum", "cat": "VNY",
     "topic": "steps, error text, executor. one bug per post.", "slow": 0, "mode": "forum"},

    {"key": "general", "name": "╭general", "kind": "text", "cat": "COMMUNITY",
     "topic": "talk about anything", "slow": 0, "mode": "public"},
    {"key": "media", "name": "├media", "kind": "text", "cat": "COMMUNITY",
     "topic": "clips and screenshots", "slow": 10, "mode": "public"},
    {"key": "off-topic", "name": "├off-topic", "kind": "text", "cat": "COMMUNITY",
     "topic": "everything else", "slow": 5, "mode": "public"},
    {"key": "general vc", "name": "├general vc", "kind": "voice", "cat": "COMMUNITY",
     "bitrate": 96000, "mode": "voice"},
    {"key": "gaming 1", "name": "├gaming 1", "kind": "voice", "cat": "COMMUNITY",
     "bitrate": 96000, "mode": "voice"},
    {"key": "gaming 2", "name": "├gaming 2", "kind": "voice", "cat": "COMMUNITY",
     "bitrate": 96000, "mode": "voice"},
    {"key": "afk", "name": "╰afk", "kind": "voice", "cat": "COMMUNITY",
     "bitrate": 64000, "mode": "voice"},

    {"key": "support", "name": "╭support", "kind": "forum", "cat": "SUPPORT",
     "topic": "executor, device, what you already tried.", "slow": 0, "mode": "forum"},
    {"key": "executor-help", "name": "├executor-help", "kind": "text", "cat": "SUPPORT",
     "topic": "getting an executor to work", "slow": 10, "mode": "public"},
    {"key": "faq", "name": "╰faq", "kind": "text", "cat": "SUPPORT",
     "topic": "read before asking", "slow": 0, "mode": "readonly"},

    {"key": "staff-chat", "name": "╭staff-chat", "kind": "text", "cat": "STAFF",
     "topic": "staff only", "slow": 0, "mode": "staff"},
    {"key": "dev", "name": "├dev", "kind": "text", "cat": "STAFF",
     "topic": "builds, tests, notes", "slow": 0, "mode": "staff"},
    {"key": "commands", "name": "├commands", "kind": "text", "cat": "STAFF",
     "topic": "bot commands for staff", "slow": 0, "mode": "staff"},
    {"key": "changelog-test", "name": "├changelog-test", "kind": "text", "cat": "STAFF",
     "topic": "private changelog test channel — staff only", "slow": 0, "mode": "staff"},
    {"key": "staff vc", "name": "╰staff vc", "kind": "voice", "cat": "STAFF",
     "bitrate": 64000, "mode": "staff"},

    {"key": "join-log", "name": "╭join-log", "kind": "text", "cat": "LOGS",
     "topic": "new members + verifications", "slow": 0, "mode": "logs"},
    {"key": "left-log", "name": "├left-log", "kind": "text", "cat": "LOGS",
     "topic": "members who left", "slow": 0, "mode": "logs"},
    {"key": "mod-log", "name": "╰mod-log", "kind": "text", "cat": "LOGS",
     "topic": "moderation trail", "slow": 0, "mode": "logs"},
]

FORUM_TAGS = {
    "suggestions": ["open", "planned", "in progress", "shipped", "closed"],
    "bugs": ["open", "confirming", "fixed", "can't reproduce"],
    "support": ["open", "waiting on you", "solved"],
}

SEED_ORDER = ["welcome", "rules", "announcements", "status", "commands", "script", "faq"]


def plan() -> str:
    out = ["VNY discord layout", ""]
    out.append("roles (top to bottom): VNY(managed), " + ", ".join(r[0] for r in sorted(ROLE_SPECS, key=lambda r: -r[5])))
    out.append("")
    for cat_plain, cat_display in CATEGORY_DISPLAY.items():
        out.append(cat_display)
        for ch in CHANNELS:
            if ch["cat"] != cat_plain:
                continue
            kind = ch["kind"]
            extra = ""
            if kind == "forum":
                extra = f"  [forum: {', '.join(FORUM_TAGS[ch['key']])}]"
            elif kind == "voice":
                extra = "  [voice]"
            out.append(f"  {ch['name']}{extra}  ({ch['mode']})")
        out.append("")
    out.append("seed posts: " + ", ".join(SEED_ORDER))
    out.append("verify: button in welcome -> member role instantly; key/script member-only")
    return "\n".join(out)


# ---------------------------------------------------------------- builder
class Builder:
    def __init__(self, guild: discord.Guild, client: discord.Client):
        self.guild = guild
        self.client = client
        self.roles: dict[str, discord.Role] = {}
        self.categories: dict[str, discord.CategoryChannel] = {}
        self.channels: dict[str, discord.abc.GuildChannel] = {}

    # ---------- permissions
    def overwrites(self, mode: str) -> dict:
        everyone = self.guild.default_role
        member = self.roles["member"]
        muted = self.roles["muted"]
        support = self.roles["support"]
        moderator = self.roles["moderator"]
        ow: dict = {}

        write_deny = dict(
            send_messages=False, send_messages_in_threads=False, create_public_threads=False,
            add_reactions=False, attach_files=False, embed_links=False, speak=False,
        )

        if mode == "lobby":
            ow[everyone] = discord.PermissionOverwrite(
                view_channel=True, send_messages=False, send_messages_in_threads=False,
                create_public_threads=False, add_reactions=False, read_message_history=True)
            ow[member] = discord.PermissionOverwrite(
                view_channel=True, send_messages=False, send_messages_in_threads=False,
                create_public_threads=False, add_reactions=True, read_message_history=True)
            ow[muted] = discord.PermissionOverwrite(view_channel=True, read_message_history=True, **write_deny)
            ow[support] = discord.PermissionOverwrite(
                view_channel=True, send_messages=True, send_messages_in_threads=False,
                add_reactions=True, embed_links=True, attach_files=True, read_message_history=True,
                manage_messages=True)
            ow[moderator] = discord.PermissionOverwrite(
                view_channel=True, send_messages=True, send_messages_in_threads=True,
                create_public_threads=True, add_reactions=True, embed_links=True, attach_files=True,
                read_message_history=True, manage_messages=True, manage_threads=True)

        elif mode == "announce":
            ow[everyone] = discord.PermissionOverwrite(
                view_channel=True, send_messages=False, send_messages_in_threads=False,
                create_public_threads=False, add_reactions=False, read_message_history=True)
            ow[member] = discord.PermissionOverwrite(
                view_channel=True, send_messages=False, send_messages_in_threads=False,
                create_public_threads=False, add_reactions=True, read_message_history=True)
            ow[muted] = discord.PermissionOverwrite(view_channel=True, read_message_history=True, **write_deny)
            staff_read = dict(
                view_channel=True, send_messages=True, send_messages_in_threads=True,
                create_public_threads=True, add_reactions=True, embed_links=True, attach_files=True,
                read_message_history=True, manage_messages=True, manage_threads=True)
            ow[support] = discord.PermissionOverwrite(**staff_read)
            ow[moderator] = discord.PermissionOverwrite(**staff_read)

        elif mode == "readonly":
            ow[everyone] = discord.PermissionOverwrite(view_channel=False)
            ow[member] = discord.PermissionOverwrite(
                view_channel=True, send_messages=False, send_messages_in_threads=False,
                create_public_threads=False, add_reactions=True, read_message_history=True)
            ow[muted] = discord.PermissionOverwrite(view_channel=True, read_message_history=True, **write_deny)
            staff_read = dict(
                view_channel=True, send_messages=True, send_messages_in_threads=True,
                create_public_threads=True, add_reactions=True, embed_links=True, attach_files=True,
                read_message_history=True, manage_messages=True, manage_threads=True)
            ow[support] = discord.PermissionOverwrite(**staff_read)
            ow[moderator] = discord.PermissionOverwrite(**staff_read)

        elif mode in ("public", "forum"):
            ow[everyone] = discord.PermissionOverwrite(view_channel=False)
            ow[member] = discord.PermissionOverwrite(
                view_channel=True, send_messages=True, send_messages_in_threads=True,
                create_public_threads=True, embed_links=True, attach_files=True,
                add_reactions=True, read_message_history=True)
            ow[muted] = discord.PermissionOverwrite(view_channel=True, read_message_history=True, **write_deny)
            staff_chat = dict(
                view_channel=True, send_messages=True, send_messages_in_threads=True,
                create_public_threads=True, manage_messages=True, manage_threads=True,
                embed_links=True, attach_files=True, add_reactions=True, read_message_history=True)
            ow[support] = discord.PermissionOverwrite(**staff_chat)
            ow[moderator] = discord.PermissionOverwrite(**staff_chat)

        elif mode == "voice":
            ow[everyone] = discord.PermissionOverwrite(view_channel=False, connect=False)
            ow[member] = discord.PermissionOverwrite(view_channel=True, connect=True, speak=True, read_message_history=True)
            ow[muted] = discord.PermissionOverwrite(view_channel=True, connect=True, speak=False, read_message_history=True)
            ow[support] = discord.PermissionOverwrite(view_channel=True, connect=True, speak=True, read_message_history=True)
            ow[moderator] = discord.PermissionOverwrite(
                view_channel=True, connect=True, speak=True, read_message_history=True,
                mute_members=True, deafen_members=True, move_members=True)

        elif mode == "staff":
            ow[everyone] = discord.PermissionOverwrite(view_channel=False, connect=False)
            ow[member] = discord.PermissionOverwrite(view_channel=False)
            ow[muted] = discord.PermissionOverwrite(view_channel=False)
            ow[support] = discord.PermissionOverwrite(view_channel=False)
            ow[moderator] = discord.PermissionOverwrite(
                view_channel=True, send_messages=True, send_messages_in_threads=True,
                create_public_threads=True, embed_links=True, attach_files=True,
                add_reactions=True, read_message_history=True, manage_messages=True,
                manage_threads=True, connect=True, speak=True)

        elif mode == "logs":
            ow[everyone] = discord.PermissionOverwrite(view_channel=False)
            ow[member] = discord.PermissionOverwrite(view_channel=False)
            ow[muted] = discord.PermissionOverwrite(view_channel=False)
            ow[support] = discord.PermissionOverwrite(view_channel=False)
            ow[moderator] = discord.PermissionOverwrite(
                view_channel=True, send_messages=False, send_messages_in_threads=False,
                create_public_threads=False, add_reactions=False, read_message_history=True)

        return ow

    # ---------- roles
    async def ensure_roles(self) -> None:
        existing = {r.name.lower(): r for r in self.guild.roles}
        for name, colour, hoist, mentionable, perms, _pos in ROLE_SPECS:
            role = existing.get(name)
            if role is None:
                role = await self.guild.create_role(
                    name=name, colour=discord.Colour(colour), hoist=hoist,
                    mentionable=mentionable, permissions=discord.Permissions(**perms),
                    reason="VNY layout")
                print(f"role + {name}")
            else:
                await role.edit(colour=discord.Colour(colour), hoist=hoist,
                                mentionable=mentionable,
                                permissions=discord.Permissions(**perms), reason="VNY layout")
            self.roles[name] = role

        # @everyone gets nothing by base; every channel is explicit
        try:
            await self.guild.default_role.edit(permissions=discord.Permissions.none(), reason="VNY layout")
        except discord.HTTPException as exc:
            print(f"@everyone edit skipped: {exc}")

        me = self.guild.get_member(self.client.user.id)
        if me and self.roles["bots"] not in me.roles:
            try:
                await me.add_roles(self.roles["bots"], reason="VNY layout")
            except discord.HTTPException as exc:
                print(f"self role skipped: {exc}")

        # lift the bot's managed top role so the stack can sit underneath it
        top = self.guild.me.top_role
        try:
            if top.position < 15:
                await self.guild.edit_role_positions(positions={top: 15})
        except discord.HTTPException:
            pass
        positions = {self.roles[name]: pos for name, _c, _h, _m, _p, pos in ROLE_SPECS}
        try:
            await self.guild.edit_role_positions(positions=positions)
        except discord.HTTPException as exc:
            print(f"role order skipped: {exc}")

    # ---------- categories
    async def ensure_categories(self) -> None:
        by_name = {c.name: c for c in self.guild.categories}
        for i, (plain, display) in enumerate(CATEGORY_DISPLAY.items()):
            cat = by_name.get(display) or by_name.get(plain)
            ow = self.overwrites(CATEGORY_MODE[plain])
            if cat is None:
                cat = await self.guild.create_category(name=display, overwrites=ow, position=i, reason="VNY layout")
                print(f"category + {display}")
            else:
                await cat.edit(name=display, overwrites=ow, position=i, reason="VNY layout")
            self.categories[plain] = cat

    # ---------- channels
    async def ensure_channels(self) -> None:
        # drop old template channels
        for channel in list(self.guild.channels):
            if plain_name(channel.name) in ("introductions", "chat", "pics") and plain_name(channel.name) not in {c["key"] for c in CHANNELS}:
                try:
                    await channel.delete(reason="VNY layout cleanup")
                    print(f"removed old channel {channel.name}")
                except discord.HTTPException as exc:
                    print(f"cleanup skipped {channel.name}: {exc}")

        by_name = {c.name: c for c in self.guild.channels}
        by_plain = {plain_name(c.name): c for c in self.guild.channels}
        for spec in CHANNELS:
            key = spec["key"]
            display = spec["name"]
            cat = self.categories[spec["cat"]]
            mode = spec["mode"]
            ow = self.overwrites(mode)
            ch = by_name.get(display) or by_name.get(key) or by_plain.get(key)
            kind = spec["kind"]

            if kind == "text":
                if ch is None:
                    ch = await cat.create_text_channel(
                        name=display, topic=spec["topic"], overwrites=ow,
                        slowmode_delay=spec["slow"], reason="VNY layout")
                    print(f"channel + {display}")
                else:
                    await ch.edit(name=display, category=cat, topic=spec["topic"],
                                  slowmode_delay=spec["slow"], overwrites=ow, reason="VNY layout")
            elif kind == "forum":
                existing_tags = {t.name: t for t in getattr(ch, "available_tags", [])} if ch is not None else {}
                tags = [existing_tags.get(name) or discord.ForumTag(name=name) for name in FORUM_TAGS[key]]
                kw = dict(name=display, topic=spec["topic"], overwrites=ow,
                          available_tags=tags, reason="VNY layout")
                if ch is None:
                    ch = await cat.create_forum(**kw)
                    print(f"forum + {display}")
                else:
                    await ch.edit(category=cat, **kw)
            elif kind == "voice":
                if ch is None:
                    ch = await cat.create_voice_channel(
                        name=display, bitrate=spec.get("bitrate", 64000), overwrites=ow, reason="VNY layout")
                    print(f"voice + {display}")
                else:
                    await ch.edit(name=display, category=cat, bitrate=spec.get("bitrate", 64000),
                                  overwrites=ow, reason="VNY layout")
            self.channels[key] = ch

        await self.ensure_order()

    async def ensure_order(self) -> None:
        for plain, cat in self.categories.items():
            text_pos = 0
            voice_pos = 0
            for spec in CHANNELS:
                if spec["cat"] != plain:
                    continue
                ch = self.channels.get(spec["key"])
                if ch is None:
                    continue
                is_voice = spec["kind"] == "voice"
                pos = voice_pos if is_voice else text_pos
                if is_voice:
                    voice_pos += 1
                else:
                    text_pos += 1
                if ch.category_id != cat.id or getattr(ch, "position", pos) != pos:
                    try:
                        await ch.edit(category=cat, position=pos, reason="VNY layout")
                    except discord.HTTPException as exc:
                        print(f"order skipped {spec['key']}: {exc}")

    async def ensure_guild_settings(self) -> None:
        afk = self.channels.get("afk")
        try:
            await self.guild.edit(
                verification_level=discord.VerificationLevel.high,
                explicit_content_filter=discord.ContentFilter.all_members,
                default_notifications=discord.NotificationLevel.only_mentions,
                afk_timeout=300,
                afk_channel=afk if isinstance(afk, discord.VoiceChannel) else None,
                reason="VNY layout")
        except discord.HTTPException as exc:
            print(f"guild settings partially skipped: {exc}")

    # ---------- seeded texts
    async def seed_texts(self) -> int:
        content = load_content()
        updated = 0
        for key in SEED_ORDER:
            spec = content["embeds"].get(key)
            channel = self.channels.get(key) or find_guild_channel(self.guild, key)
            if spec is None or channel is None:
                continue
            embed = build_embed(spec, content)
            existing = None
            try:
                async for message in channel.history(limit=30):
                    if message.author.id == self.client.user.id:
                        existing = message
                        break
            except discord.HTTPException:
                existing = None
            if key == "welcome":
                view = welcome_view()
            elif key == "commands":
                view = StaffPanelView()
            else:
                view = None
            try:
                if existing is not None:
                    await existing.edit(embed=embed, view=view)
                    print(f"text updated #{channel.name}")
                else:
                    await channel.send(embed=embed, view=view)
                    print(f"text posted #{channel.name}")
                updated += 1
            except discord.HTTPException as exc:
                print(f"text skipped #{channel.name}: {exc}")
        return updated

    async def build(self) -> None:
        await self.ensure_roles()
        await self.ensure_categories()
        await self.ensure_channels()
        await self.ensure_guild_settings()
        await self.seed_texts()


# ---------------------------------------------------------------- verify flow
async def perform_verify(guild: discord.Guild, member: discord.Member) -> str:
    """Grant both verified roles. Returns ok, already, or fail."""
    roles = {r.name: r for r in guild.roles}
    member_role = roles.get("member")
    remnant_role = roles.get("remnant")
    if member_role is None or remnant_role is None:
        return "fail"
    current = {r.id for r in member.roles}
    needed = [role for role in (member_role, remnant_role)
              if role is not None and role.id not in current]
    if not needed:
        return "already"
    try:
        await member.add_roles(*needed, reason="VNY verify")
    except discord.HTTPException:
        return "fail"
    return "ok"


async def sync_verified_roles(guild: discord.Guild, member: discord.Member) -> list[str]:
    """If the member has either verified role, make sure they have both."""
    if member.bot:
        return []
    roles = {r.name: r for r in guild.roles}
    member_role = roles.get("member")
    remnant_role = roles.get("remnant")
    if member_role is None or remnant_role is None:
        return []
    current = {r.id for r in member.roles}
    has_member = member_role.id in current
    has_remnant = remnant_role.id in current
    if not (has_member or has_remnant):
        return []
    needed = []
    if not has_member:
        needed.append(member_role)
    if not has_remnant:
        needed.append(remnant_role)
    if not needed:
        return []
    try:
        await member.add_roles(*needed, reason="VNY verified role sync")
    except discord.HTTPException:
        return []
    return [r.name for r in needed]


async def reconcile_verified_roles(guild: discord.Guild) -> tuple[int, list[str]]:
    updated = 0
    details: list[str] = []
    for member in list(guild.members):
        added = await sync_verified_roles(guild, member)
        if added:
            updated += 1
            line = f"{member} +{', '.join(added)}"
            details.append(line)
            print(f"role sync: {line}", flush=True)
    return updated, details


async def log_event(guild: discord.Guild, text: str) -> None:
    log = find_guild_channel(guild, "join-log")
    if not isinstance(log, discord.TextChannel):
        return
    try:
        await log.send(embed=discord.Embed(description=text, colour=discord.Colour(DIM)))
    except discord.HTTPException:
        pass


# ---------------------------------------------------------------- OAuth2 verify (RestoreCord-style)
OAUTH_STATES: dict[str, float] = {}
OAUTH_LOCK = threading.Lock()
OAUTH_STATE_TTL = 600


def oauth_config() -> dict:
    public_url = (os.getenv("PUBLIC_URL") or "https://vny-hub-bot.onrender.com").rstrip("/")
    return {
        "client_id": (os.getenv("DISCORD_CLIENT_ID") or "1584656267362959433").strip(),
        "client_secret": (os.getenv("DISCORD_CLIENT_SECRET") or "").strip(),
        "redirect_uri": (os.getenv("VERIFY_REDIRECT_URI") or f"{public_url}/verify/callback").strip(),
        "public_url": public_url,
        "required_guild_id": (os.getenv("REQUIRED_GUILD_ID") or os.getenv("GUILD_ID") or "").strip(),
        "bot_token": (os.getenv("BOT_TOKEN") or os.getenv("DISCORD_BOT_TOKEN") or "").strip(),
    }


def oauth_enabled() -> bool:
    cfg = oauth_config()
    return bool(cfg["client_id"] and cfg["client_secret"])


def oauth_authorize_url() -> str:
    cfg = oauth_config()
    params = urllib.parse.urlencode({
        "client_id": cfg["client_id"],
        "redirect_uri": cfg["redirect_uri"],
        "response_type": "code",
        "scope": "identify guilds.join",
        "prompt": "consent",
    })
    return "https://discord.com/oauth2/authorize?" + params


def _discord_json(method: str, path: str, token: str, body: Optional[dict] = None,
                  bearer: bool = False) -> tuple[int, dict]:
    headers = {
        "Authorization": ("Bearer " if bearer else "Bot ") + token,
        "User-Agent": "DiscordBot (vny-hub, 1.0)",
        "Content-Type": "application/json",
    }
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request("https://discord.com/api/v10" + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read().decode("utf-8")
            return response.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"message": raw[:300]}


def _oauth_exchange(code: str) -> dict:
    cfg = oauth_config()
    data = urllib.parse.urlencode({
        "client_id": cfg["client_id"],
        "client_secret": cfg["client_secret"],
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": cfg["redirect_uri"],
    }).encode("utf-8")
    request = urllib.request.Request(
        "https://discord.com/api/oauth2/token", data=data, method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": "vny-hub-bot"})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def oauth_verify_token(access_token: str) -> tuple[bool, str]:
    cfg = oauth_config()
    if not cfg["bot_token"]:
        return False, "bot token missing"
    try:
        status, user = _discord_json("GET", "/users/@me", access_token, bearer=True)
        if status != 200 or "id" not in user:
            return False, f"identity failed ({status})"
        user_id = user["id"]
        required = cfg["required_guild_id"]
        if required:
            status, body = _discord_json("PUT", f"/guilds/{required}/members/{user_id}", cfg["bot_token"],
                                         {"access_token": access_token})
            if status not in (200, 201, 204):
                return False, f"join failed ({status}): {body.get('message', '')}"
        hub = (os.getenv("GUILD_ID") or "").strip()
        if hub:
            status, roles = _discord_json("GET", f"/guilds/{hub}/roles", cfg["bot_token"])
            if status != 200 or not isinstance(roles, list):
                return False, f"roles lookup failed ({status})"
            wanted = {r["name"]: r["id"] for r in roles if r.get("name") in ("member", "remnant")}
            for name in ("member", "remnant"):
                role_id = wanted.get(name)
                if not role_id:
                    continue
                st, body = _discord_json("PUT", f"/guilds/{hub}/members/{user_id}/roles/{role_id}", cfg["bot_token"])
                if st == 404:
                    return False, "join the VNY server first"
                if st not in (200, 204):
                    return False, f"role failed ({st})"
        return True, user.get("username", "verified")
    except Exception as exc:
        return False, str(exc)


def oauth_page(title: str, body: str, ok: bool) -> bytes:
    accent = "#2ecc71" if ok else "#ff5c5c"
    title = html.escape(title)
    return (
        "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
        f"<title>{title}</title><style>body{{margin:0;background:#0b0f17;color:#e8eefc;font-family:system-ui,sans-serif;"
        "display:flex;min-height:100vh;align-items:center;justify-content:center}"
        ".card{background:#121826;border:1px solid #1f2a44;border-radius:14px;padding:36px 42px;max-width:420px;text-align:center}"
        f"h1{{margin:0 0 12px;font-size:22px;color:{accent}}}p{{margin:0;line-height:1.5;color:#9fb0d0}}"
        "a{color:#4f8dff}</style></head><body><div class='card'>"
        f"<h1>{title}</h1><p>{body}</p></div></body></html>"
    ).encode("utf-8")


def oauth_start() -> tuple[int, dict, str]:
    with OAUTH_LOCK:
        now = time.time()
        for key in [k for k, exp in OAUTH_STATES.items() if exp < now]:
            OAUTH_STATES.pop(key, None)
        state = os.urandom(24).hex()
        OAUTH_STATES[state] = now + OAUTH_STATE_TTL
    return 302, {"Location": oauth_authorize_url()}, ""


def oauth_callback(code: str, state: str) -> tuple[int, dict, str]:
    with OAUTH_LOCK:
        expires = OAUTH_STATES.pop(state, 0)
    if not state or expires < time.time():
        return 400, {"Content-Type": "text/html; charset=utf-8"}, oauth_page(
            "verify expired", "go back to Discord and hit verify again.", False).decode("utf-8")
    try:
        token_data = _oauth_exchange(code)
    except Exception as exc:
        return 400, {"Content-Type": "text/html; charset=utf-8"}, oauth_page(
            "verify failed", f"Discord rejected the authorization ({exc}).", False).decode("utf-8")
    access_token = token_data.get("access_token", "")
    if not access_token:
        return 400, {"Content-Type": "text/html; charset=utf-8"}, oauth_page(
            "verify failed", "no access token returned.", False).decode("utf-8")
    ok, detail = oauth_verify_token(access_token)
    if not ok:
        return 400, {"Content-Type": "text/html; charset=utf-8"}, oauth_page(
            "verify failed", f"{detail}. go back to Discord and try again.", False).decode("utf-8")
    hub = os.getenv("GUILD_ID", "")
    link = f"discord://-/channels/{hub}" if hub else "discord://-/channels/@me"
    body = f"<b>{html.escape(detail)}</b>, you're in. return to Discord — channels are open.<br><br><a href='{link}'>open VNY</a>"
    return 200, {"Content-Type": "text/html; charset=utf-8"}, oauth_page("verified", body, True).decode("utf-8")


def verify_link_url() -> str:
    return (os.getenv("VERIFY_LINK_URL") or "").strip()


def verify_link_view() -> discord.ui.View:
    view = discord.ui.View(timeout=None)
    url = verify_link_url() or f"{oauth_config()['public_url']}/verify"
    view.add_item(discord.ui.Button(label="verify", style=discord.ButtonStyle.link, url=url))
    return view


def welcome_view() -> discord.ui.View:
    return verify_link_view() if (verify_link_url() or oauth_enabled()) else VerifyView()


class VerifyView(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)

    @discord.ui.button(label="verify", style=discord.ButtonStyle.success, custom_id="vny:verify")
    async def verify(self, interaction: discord.Interaction, button: discord.ui.Button):
        content = load_content()
        if interaction.guild is None or not isinstance(interaction.user, discord.Member):
            await interaction.response.send_message(
                render_text(content["responses"]["verify_only_guild"], content), ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True, thinking=True)
        status = await perform_verify(interaction.guild, interaction.user)
        if status == "ok":
            await interaction.followup.send(
                render_text(content["responses"]["verify_ok"], content), ephemeral=True)
            await log_event(interaction.guild, f"{interaction.user.mention} verified · {interaction.guild.member_count} members")
            if hasattr(interaction.client, "reporter"):
                interaction.client.reporter.emit("verify",
                    user_id=str(interaction.user.id),
                    username=interaction.user.name,
                    status="verified", source="button",
                    roles_assigned=["member", "remnant"])
        elif status == "already":
            await interaction.followup.send(
                render_text(content["responses"]["verify_already"], content), ephemeral=True)
        else:
            await interaction.followup.send(
                render_text(content["responses"]["verify_fail"], content), ephemeral=True)


# ---------------------------------------------------------------- slash commands
def is_member_user(user) -> bool:
    if not isinstance(user, discord.Member):
        return False
    if user.guild_permissions.administrator:
        return True
    names = {r.name for r in user.roles}
    return bool(names & {"owner", "admin", "moderator", "support", "member"})


def is_staff_user(user) -> bool:
    if not isinstance(user, discord.Member):
        return False
    if user.guild_permissions.administrator:
        return True
    return bool({r.name for r in user.roles} & {"owner", "admin", "moderator", "support"})


async def require_member(interaction: discord.Interaction) -> bool:
    if is_member_user(interaction.user):
        return True
    content = load_content()
    await interaction.response.send_message(render_text(content["responses"]["member_only"], content), ephemeral=True)
    return False


async def require_staff(interaction: discord.Interaction) -> bool:
    if is_staff_user(interaction.user):
        return True
    content = load_content()
    await interaction.response.send_message(render_text(content["responses"]["staff_only"], content), ephemeral=True)
    return False


def parse_embed_color(raw: str, default: int = ACCENT) -> int:
    text = (raw or "").strip().lower()
    if not text:
        return default
    palette = {
        "mavi": ACCENT, "blue": ACCENT,
        "kırmızı": 0xE05252, "kirmizi": 0xE05252, "red": 0xE05252,
        "yeşil": 0x2ECC71, "yesil": 0x2ECC71, "green": 0x2ECC71,
        "altın": 0xF1C40F, "altin": 0xF1C40F, "gold": 0xF1C40F, "sarı": 0xF1C40F,
        "mor": 0x9B59B6, "purple": 0x9B59B6,
        "gri": 0x4A4F5A, "gray": 0x4A4F5A, "grey": 0x4A4F5A,
        "pembe": 0xEB459E, "pink": 0xEB459E,
        "turuncu": 0xE67E22, "orange": 0xE67E22,
    }
    if text in palette:
        return palette[text]
    value = text.lstrip("#")
    if len(value) == 6:
        try:
            return int(value, 16)
        except ValueError:
            pass
    return default


def format_changelog_body(notes: str) -> str:
    """Parse notes into changelog format.
    section header: line ending with ':'
    feature tags: line ending with NEW or FIX (case insensitive)
    separator: empty line or '//'
    """
    raw_lines = re.split(r"[\r\n]", notes or "")
    sections: list[list[str]] = []
    current: list[str] = []

    for raw in raw_lines:
        line = raw.strip()
        if not line or line in ("//", "---"):
            if current:
                sections.append(current)
                current = []
            continue
        current.append(line)
    if current:
        sections.append(current)

    output_parts: list[str] = []
    for section in sections:
        lines: list[str] = []
        for i, line in enumerate(section):
            # section header: ends with ':'
            if line.endswith(":") and not line.endswith("::"):
                lines.append(f"**{line[:-1].strip().lower()}**")
                continue
            # extract NEW/FIX tag from end
            tag = ""
            text = line
            tag_match = re.search(r"\s+(NEW|FIX)\s*$", line, re.IGNORECASE)
            if tag_match:
                tag = tag_match.group(1).upper()
                text = line[:tag_match.start()].strip()
            # format as feature line
            if tag:
                lines.append(f"\u203a {text}  `{tag}`")
            else:
                lines.append(f"\u203a {text}")
        output_parts.append("\n".join(lines))

    return "\n\n".join(output_parts)


def build_changelog_embed(version: str, heading: str, notes: str,
                          top_line: str = "remnant script update",
                          footer: str = "VNY / changelog") -> discord.Embed:
    version_text = (version or "").strip()
    title = (heading or "").strip() or f"VNY // REMNANT v{version_text}"
    stamp = datetime.now(timezone(timedelta(hours=3))).strftime("%Y-%m-%d")
    top = (top_line or "").strip()
    intro = f"{top} \u00b7 {stamp}" if top else ""
    body = format_changelog_body(notes)
    description = f"{intro}\n\n{body}" if intro else body
    if len(description) > 4096:
        description = description[:4093].rstrip() + "..."
    embed = discord.Embed(title=title, description=description, colour=discord.Colour(ACCENT))
    embed.set_footer(text=(footer or "").strip() or "VNY / changelog")
    return embed


async def post_changelog(interaction: discord.Interaction, version: str, heading: str, notes: str,
                         target: Optional[discord.TextChannel] = None,
                         top_line: str = "remnant script update",
                         footer: str = "VNY / changelog") -> None:
    if target is None and interaction.guild:
        target = find_guild_channel(interaction.guild, "changelog")
    if not isinstance(target, discord.TextChannel):
        await interaction.response.send_message("changelog channel not found.", ephemeral=True)
        return
    await interaction.response.defer(ephemeral=True)
    embed = build_changelog_embed(version, heading, notes, top_line, footer)
    remnant = next((r for r in interaction.guild.roles if r.name == "remnant"), None)
    allowed = discord.AllowedMentions(roles=[remnant] if remnant is not None else [])
    try:
        await target.send(content=remnant.mention if remnant is not None else None, embed=embed, allowed_mentions=allowed)
    except discord.HTTPException as exc:
        await interaction.followup.send(f"could not send: {exc}", ephemeral=True)
        return
    await interaction.followup.send(f"changelog posted: {target.mention}", ephemeral=True)


class EmbedModal(discord.ui.Modal):
    def __init__(self, channel_id: int):
        super().__init__(title="Create embed")
        self.channel_id = channel_id
        self.heading = discord.ui.TextInput(
            label="Title (optional)", required=False, max_length=256, placeholder="VNY announcement")
        self.body = discord.ui.TextInput(
            label="Content", style=discord.TextStyle.paragraph, required=True, max_length=4000,
            placeholder="write the embed content here")
        self.color = discord.ui.TextInput(
            label="Color (blue, red, green, gold, purple)", required=False, max_length=30,
            placeholder="blue")
        self.footer = discord.ui.TextInput(
            label="Footer (optional)", required=False, max_length=2048, placeholder="VNY")
        self.image = discord.ui.TextInput(
            label="Image URL (optional)", required=False, max_length=1000,
            placeholder="https://...")
        for field in (self.heading, self.body, self.color, self.footer, self.image):
            self.add_item(field)

    async def on_submit(self, interaction: discord.Interaction):
        if not is_staff_user(interaction.user):
            await interaction.response.send_message("staff only.", ephemeral=True)
            return
        target = interaction.guild.get_channel(self.channel_id) if interaction.guild else None
        if not isinstance(target, discord.TextChannel):
            await interaction.response.send_message("target channel not found.", ephemeral=True)
            return
        heading = str(self.heading.value).strip()
        description = str(self.body.value).strip()
        if not description:
            await interaction.response.send_message("content cannot be empty.", ephemeral=True)
            return
        footer = str(self.footer.value).strip() or "VNY"
        image = str(self.image.value).strip()
        if image and not image.startswith(("http://", "https://")):
            await interaction.response.send_message("image URL must start with http(s).", ephemeral=True)
            return
        embed = discord.Embed(
            title=heading if heading else None,
            description=description,
            colour=discord.Colour(parse_embed_color(str(self.color.value))),
        )
        embed.set_footer(text=footer)
        if image:
            embed.set_image(url=image)
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            await target.send(embed=embed)
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not send: {exc}", ephemeral=True)
            return
        await interaction.followup.send(f"embed posted: {target.mention}", ephemeral=True)


class ChangelogBuilderView(discord.ui.View):
    """interactive changelog builder — preview before posting."""
    def __init__(self, user_id: int, channel: Optional[discord.TextChannel] = None):
        super().__init__(timeout=None)
        self.user_id = user_id
        self.version = ""
        self.notes = ""
        self.target_channel = channel

    def build_preview(self) -> discord.Embed:
        if not self.version and not self.notes:
            embed = discord.Embed(
                title="changelog builder",
                description=(
                    "click **version + content** and fill in the form.\n"
                    "the preview appears here — hit **post** when ready."
                ),
                colour=discord.Colour(ACCENT))
            ch = self.target_channel
            embed.set_footer(text=f"target: #{ch.name}" if ch else "target: #changelog")
            return embed
        return build_changelog_embed(self.version, "", self.notes)

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id != self.user_id or not is_staff_user(interaction.user):
            await interaction.response.send_message(
                "only the staff member who opened this form can use it.", ephemeral=True)
            return False
        return True

    async def on_error(self, interaction: discord.Interaction, error: Exception, item: discord.ui.Item) -> None:
        traceback.print_exception(type(error), error, error.__traceback__)
        try:
            message = f"error: {type(error).__name__}: {str(error)[:250]}"
            if interaction.response.is_done():
                await interaction.followup.send(message, ephemeral=True)
            else:
                await interaction.response.send_message(message, ephemeral=True)
        except Exception:
            pass

    @discord.ui.button(label="Version + Content", style=discord.ButtonStyle.primary, row=0)
    async def edit_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
        await interaction.response.send_modal(ChangelogEditModal(self))

    @discord.ui.button(label="Post", style=discord.ButtonStyle.success, row=0)
    async def send_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
        if not self.version or not self.notes:
            await interaction.response.send_message("enter version and content first.", ephemeral=True)
            return
        target = self.target_channel
        if target is None and interaction.guild:
            target = find_guild_channel(interaction.guild, "changelog")
        if not isinstance(target, discord.TextChannel):
            await interaction.response.send_message("changelog channel not found.", ephemeral=True)
            return
        await interaction.response.defer()
        embed = build_changelog_embed(self.version, "", self.notes)
        guild = interaction.guild
        remnant = next((r for r in guild.roles if r.name == "remnant"), None) if guild else None
        allowed = discord.AllowedMentions(roles=[remnant] if remnant else [])
        try:
            await target.send(content=remnant.mention if remnant else None, embed=embed, allowed_mentions=allowed)
        except discord.HTTPException as exc:
            failed = discord.Embed(
                title="could not send",
                description=str(exc)[:500],
                colour=discord.Colour(RED))
            await interaction.edit_original_response(embed=failed, view=self)
            return
        for item in self.children:
            item.disabled = True  # type: ignore[union-attr]
        done = discord.Embed(
            title=f"v{self.version} changelog posted",
            description=f"posted to {target.mention}.",
            colour=discord.Colour.green())
        await interaction.edit_original_response(embed=done, view=self)
        self.stop()

    @discord.ui.button(label="Cancel", style=discord.ButtonStyle.secondary, row=0)
    async def cancel_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
        for item in self.children:
            item.disabled = True  # type: ignore[union-attr]
        done = discord.Embed(title="cancelled.", colour=discord.Colour.greyple())
        await interaction.response.edit_message(embed=done, view=self)
        self.stop()


class ChangelogEditModal(discord.ui.Modal):
    """modal for version + notes, used by ChangelogBuilderView."""
    def __init__(self, builder: ChangelogBuilderView):
        super().__init__(title="Changelog")
        self.builder = builder
        self.version_input = discord.ui.TextInput(
            label="Version", default=builder.version, required=True, max_length=32,
            placeholder="5.9.2")
        self.notes_input = discord.ui.TextInput(
            label="Content",
            style=discord.TextStyle.paragraph, default=builder.notes, required=True,
            max_length=3500,
            placeholder="combat:\nparry support NEW\nfix FIX\n\ncompat:\npatch NEW")
        self.add_item(self.version_input)
        self.add_item(self.notes_input)

    async def on_submit(self, interaction: discord.Interaction):
        self.builder.version = str(self.version_input.value).strip()
        self.builder.notes = str(self.notes_input.value).strip()
        embed = self.builder.build_preview()
        try:
            await interaction.response.edit_message(embed=embed, view=self.builder)
        except discord.HTTPException:
            if not interaction.response.is_done():
                await interaction.response.defer()
            await interaction.edit_original_response(embed=embed, view=self.builder)


class ChannelPickerView(discord.ui.View):
    def __init__(self, purpose: str = "embed"):
        super().__init__(timeout=300)
        self.purpose = purpose

    @discord.ui.select(
        cls=discord.ui.ChannelSelect,
        channel_types=[discord.ChannelType.text],
        placeholder="Select target channel",
        min_values=1,
        max_values=1,
    )
    async def pick(self, interaction: discord.Interaction, select: discord.ui.ChannelSelect):
        if not is_staff_user(interaction.user):
            await interaction.response.send_message("staff only.", ephemeral=True)
            return
        channel = select.values[0]
        if self.purpose == "changelog":
            target = interaction.guild.get_channel(channel.id) if interaction.guild else None
            if target is None and interaction.guild:
                try:
                    target = await interaction.guild.fetch_channel(channel.id)
                except discord.HTTPException:
                    target = None
            builder = ChangelogBuilderView(
                interaction.user.id,
                target if isinstance(target, discord.TextChannel) else None)
            await interaction.response.edit_message(
                content=None, embed=builder.build_preview(), view=builder)
            self.stop()
            return
        await interaction.response.send_modal(EmbedModal(channel.id))


class StaffPanelView(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)

    @discord.ui.button(label="New Embed", style=discord.ButtonStyle.primary, custom_id="vny:panel_embed")
    async def new_embed(self, interaction: discord.Interaction, button: discord.ui.Button):
        if not is_staff_user(interaction.user):
            await interaction.response.send_message("staff only.", ephemeral=True)
            return
        await interaction.response.send_message("Select target channel:", view=ChannelPickerView(), ephemeral=True)

    @discord.ui.button(label="Changelog", style=discord.ButtonStyle.secondary, custom_id="vny:panel_changelog")
    async def new_changelog(self, interaction: discord.Interaction, button: discord.ui.Button):
        if not is_staff_user(interaction.user):
            await interaction.response.send_message("staff only.", ephemeral=True)
            return
        await interaction.response.send_message("Select the changelog channel:", view=ChannelPickerView("changelog"), ephemeral=True)


def register_commands(bot: commands.Bot) -> None:
    tree = bot.tree

    @tree.command(name="verify", description="verify and unlock the server")
    async def verify_cmd(interaction: discord.Interaction):
        if interaction.guild is None or not isinstance(interaction.user, discord.Member):
            content = load_content()
            await interaction.response.send_message(
                render_text(content["responses"]["verify_only_guild"], content), ephemeral=True)
            return
        if verify_link_url() or oauth_enabled():
            await interaction.response.send_message(
                "hit **verify** to authorize with Discord, unlock the server and get your roles.",
                view=verify_link_view(), ephemeral=True)
            return
        content = load_content()
        await interaction.response.defer(ephemeral=True)
        status = await perform_verify(interaction.guild, interaction.user)
        if status == "ok":
            await interaction.followup.send(
                render_text(content["responses"]["verify_ok"], content), ephemeral=True)
            await log_event(interaction.guild, f"{interaction.user.mention} verified · {interaction.guild.member_count} members")
            if hasattr(interaction.client, "reporter"):
                interaction.client.reporter.emit("verify",
                    user_id=str(interaction.user.id),
                    username=interaction.user.name,
                    status="verified", source="slash_command",
                    roles_assigned=["member", "remnant"])
        elif status == "already":
            await interaction.followup.send(
                render_text(content["responses"]["verify_already"], content), ephemeral=True)
        else:
            await interaction.followup.send(
                render_text(content["responses"]["verify_fail"], content), ephemeral=True)

    @tree.command(name="script", description="script info + loadstring")
    async def script_cmd(interaction: discord.Interaction):
        if not await require_member(interaction):
            return
        content = load_content()
        embed = build_embed(content["embeds"]["script"], content)
        await interaction.response.send_message(embed=embed, ephemeral=True)

    @tree.command(name="help", description="list every bot command")
    async def help_cmd(interaction: discord.Interaction):
        content = load_content()
        embed = build_embed(content["embeds"]["commands"], content)
        await interaction.response.send_message(embed=embed, ephemeral=True)

    @tree.command(name="ping", description="show bot latency")
    async def ping_cmd(interaction: discord.Interaction):
        ping = latency_ms(bot)
        await interaction.response.send_message(
            f"latency: {ping if ping is not None else '--'} ms", ephemeral=True)

    @tree.command(name="status", description="script + bot status")
    async def status_cmd(interaction: discord.Interaction):
        content = load_content()
        embed = discord.Embed(title="VNY // status", colour=discord.Colour(GREEN))
        embed.add_field(
            name="script",
            value="online · script access for verified members",
            inline=False)
        ping = latency_ms(bot)
        embed.add_field(
            name="bot",
            value=f"{ping if ping is not None else '--'} ms · up {format_uptime(time.time() - bot.started_at)}",
            inline=False)
        if interaction.guild is not None:
            member_role = next((r for r in interaction.guild.roles if r.name == "member"), None)
            remnant_role = next((r for r in interaction.guild.roles if r.name == "remnant"), None)
            verified = sum(
                1 for m in interaction.guild.members
                if member_role is not None and member_role in m.roles
                and remnant_role is not None and remnant_role in m.roles)
            embed.add_field(
                name="server",
                value=f"{interaction.guild.member_count} members · {verified} verified",
                inline=False)
        embed.set_footer(text="VNY / status")
        await interaction.response.send_message(embed=embed, ephemeral=True)

    @tree.command(name="say", description="staff: clean text post")
    @app_commands.describe(message="what to post", channel="target channel (default: here)")
    async def say_cmd(interaction: discord.Interaction, message: str,
                      channel: Optional[discord.TextChannel] = None):
        if not await require_staff(interaction):
            return
        target = channel or interaction.channel
        if not isinstance(target, discord.TextChannel):
            await interaction.response.send_message("use a text channel.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        try:
            await target.send(message)
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not send: {exc}", ephemeral=True)
            return
        await interaction.followup.send(f"posted in {target.mention}", ephemeral=True)

    @tree.command(name="embed", description="staff: build and post a custom embed with a form")
    @app_commands.describe(channel="target channel (default: here)")
    async def embed_cmd(interaction: discord.Interaction, channel: Optional[discord.TextChannel] = None):
        if not await require_staff(interaction):
            return
        target = channel or interaction.channel
        if not isinstance(target, discord.TextChannel):
            await interaction.response.send_message("pick a text channel.", ephemeral=True)
            return
        await interaction.response.send_modal(EmbedModal(target.id))

    @tree.command(name="announce", description="staff: post a quick announcement embed (custom: /embed)")
    @app_commands.describe(title="title", message="content", channel="target channel (default: here)")
    async def announce_cmd(interaction: discord.Interaction, title: str, message: str,
                           channel: Optional[discord.TextChannel] = None):
        if not await require_staff(interaction):
            return
        target = channel or interaction.channel
        if not isinstance(target, discord.TextChannel):
            await interaction.response.send_message("pick a text channel.", ephemeral=True)
            return
        embed = discord.Embed(title=title, description=message, colour=discord.Colour(ACCENT))
        embed.set_footer(text="VNY / announcements")
        await interaction.response.defer(ephemeral=True)
        try:
            await target.send(embed=embed)
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not send: {exc}", ephemeral=True)
            return
        await interaction.followup.send(f"announcement posted: {target.mention}", ephemeral=True)

    @tree.command(name="update", description="staff: build and post a changelog")
    @app_commands.describe(channel="target channel (default: #changelog)")
    async def update_cmd(interaction: discord.Interaction,
                         channel: Optional[discord.TextChannel] = None):
        if not await require_staff(interaction):
            return
        view = ChangelogBuilderView(interaction.user.id, channel)
        embed = view.build_preview()
        await interaction.response.send_message(embed=embed, view=view, ephemeral=True)

    @tree.command(name="purge", description="staff: clear recent messages in this channel")
    @app_commands.describe(count="how many messages (1-100)")
    async def purge_cmd(interaction: discord.Interaction, count: app_commands.Range[int, 1, 100]):
        if not await require_staff(interaction):
            return
        channel = interaction.channel
        if not isinstance(channel, discord.TextChannel):
            await interaction.response.send_message("use a text channel.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        try:
            deleted = await channel.purge(limit=count)
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not purge: {exc}", ephemeral=True)
            return
        await interaction.followup.send(f"cleared {len(deleted)} messages.", ephemeral=True)

    @tree.command(name="slowmode", description="staff: set slowmode on this channel")
    @app_commands.describe(seconds="0 turns it off")
    async def slowmode_cmd(interaction: discord.Interaction, seconds: app_commands.Range[int, 0, 21600]):
        if not await require_staff(interaction):
            return
        channel = interaction.channel
        if not isinstance(channel, discord.TextChannel):
            await interaction.response.send_message("use a text channel.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        try:
            await channel.edit(slowmode_delay=seconds, reason=f"slowmode by {interaction.user}")
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not update slowmode: {exc}", ephemeral=True)
            return
        await interaction.followup.send(f"slowmode set to {seconds}s.", ephemeral=True)

    @tree.command(name="lock", description="staff: stop members from posting in this channel")
    async def lock_cmd(interaction: discord.Interaction):
        if not await require_staff(interaction):
            return
        channel = interaction.channel
        if not isinstance(channel, (discord.TextChannel, discord.ForumChannel)):
            await interaction.response.send_message("use a text or forum channel.", ephemeral=True)
            return
        member = next((r for r in interaction.guild.roles if r.name == "member"), None)
        if member is None:
            await interaction.response.send_message("member role missing.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        try:
            await channel.set_permissions(member, send_messages=False, send_messages_in_threads=False,
                                          create_public_threads=False, reason=f"locked by {interaction.user}")
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not lock: {exc}", ephemeral=True)
            return
        await interaction.followup.send("locked for members.", ephemeral=True)

    @tree.command(name="unlock", description="staff: let members post in this channel again")
    async def unlock_cmd(interaction: discord.Interaction):
        if not await require_staff(interaction):
            return
        channel = interaction.channel
        if not isinstance(channel, (discord.TextChannel, discord.ForumChannel)):
            await interaction.response.send_message("use a text or forum channel.", ephemeral=True)
            return
        member = next((r for r in interaction.guild.roles if r.name == "member"), None)
        if member is None:
            await interaction.response.send_message("member role missing.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        try:
            await channel.set_permissions(member, send_messages=True, send_messages_in_threads=True,
                                          create_public_threads=True, reason=f"unlocked by {interaction.user}")
        except discord.HTTPException as exc:
            await interaction.followup.send(f"could not unlock: {exc}", ephemeral=True)
            return
        await interaction.followup.send("unlocked for members.", ephemeral=True)

    @tree.command(name="stats", description="staff: server + bot stats")
    async def stats_cmd(interaction: discord.Interaction):
        if not await require_staff(interaction):
            return
        embed = discord.Embed(title="VNY // stats", colour=discord.Colour(DIM))
        embed.add_field(name="members", value=str(interaction.guild.member_count), inline=True)
        member_role = next((r for r in interaction.guild.roles if r.name == "member"), None)
        remnant_role = next((r for r in interaction.guild.roles if r.name == "remnant"), None)
        verified = sum(
            1 for m in interaction.guild.members
            if member_role is not None and member_role in m.roles
            and remnant_role is not None and remnant_role in m.roles)
        embed.add_field(name="verified", value=str(verified), inline=True)
        ping = latency_ms(bot)
        embed.add_field(name="latency", value=f"{ping if ping is not None else '--'} ms", inline=True)
        embed.add_field(name="uptime", value=format_uptime(time.time() - bot.started_at), inline=True)
        embed.set_footer(text="VNY / stats")
        await interaction.response.send_message(embed=embed, ephemeral=True)

    @tree.command(name="syncroles", description="staff: ensure verified members have member + remnant roles")
    async def syncroles_cmd(interaction: discord.Interaction):
        if not await require_staff(interaction):
            return
        if interaction.guild is None:
            await interaction.response.send_message("use this inside the server.", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        try:
            count, details = await reconcile_verified_roles(interaction.guild)
        except Exception as exc:
            await interaction.followup.send(f"role sync failed: {type(exc).__name__}: {str(exc)[:250]}", ephemeral=True)
            return
        text = f"role sync complete: {count} member(s) updated."
        if details:
            text += "\n" + "\n".join(details[:15])
        await interaction.followup.send(text[:1900], ephemeral=True)

    @tree.command(name="reload", description="staff: reload content.json and refresh seeded messages")
    async def reload_cmd(interaction: discord.Interaction):
        if not await require_staff(interaction):
            return
        await interaction.response.defer(ephemeral=True)
        try:
            builder = Builder(interaction.guild, bot)
            count = await builder.seed_texts()
        except Exception as exc:
            await interaction.followup.send(f"reload error: {type(exc).__name__}: {str(exc)[:250]}", ephemeral=True)
            return
        await interaction.followup.send(f"content.json reloaded, {count} messages refreshed.", ephemeral=True)

    async def on_tree_error(interaction: discord.Interaction, error: Exception) -> None:
        original = getattr(error, "original", error)
        traceback.print_exception(type(original), original, original.__traceback__)
        detail = f"{type(original).__name__}: {str(original)[:250]}"
        try:
            if interaction.response.is_done():
                await interaction.followup.send(f"error: {detail}", ephemeral=True)
            else:
                await interaction.response.send_message(f"error: {detail}", ephemeral=True)
        except Exception:
            pass

    tree.on_error = on_tree_error


# ---------------------------------------------------------------- health server (Render + UptimeRobot)
_BOT_STATE: dict = {"bot": None}


def start_health_server(port: int) -> None:
    started = time.time()

    class Handler(BaseHTTPRequestHandler):
        def _reply(self, body: bytes, status: int = 200,
                   extra_headers: Optional[dict[str, str]] = None) -> None:
            self.send_response(status)
            content_type = "application/json"
            if extra_headers and "Content-Type" in extra_headers:
                content_type = extra_headers["Content-Type"]
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            for name, value in (extra_headers or {}).items():
                if name != "Content-Type":
                    self.send_header(name, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query)
            if path == "/health":
                payload = {"status": "online", "service": "vny-discord-bot", "uptime": round(time.time() - started, 1)}
                bot_obj = _BOT_STATE.get("bot")
                if bot_obj is not None:
                    try:
                        payload["ready"] = bool(bot_obj.is_ready())
                        payload["latency_ms"] = latency_ms(bot_obj)
                    except Exception:
                        pass
                self._reply(json.dumps(payload).encode("utf-8"))
                return
            if path == "/verify":
                if not oauth_enabled():
                    body = oauth_page("verify unavailable", "OAuth2 verify isn't configured yet — ping staff.", False)
                    self._reply(body, 503, {"Content-Type": "text/html; charset=utf-8"})
                    return
                status, headers, body = oauth_start()
                self._reply(body.encode("utf-8") if isinstance(body, str) else body, status, headers)
                return
            if path == "/verify/callback":
                code = (query.get("code") or [""])[0]
                state = (query.get("state") or [""])[0]
                error = (query.get("error") or [""])[0]
                if error:
                    body = oauth_page("verify canceled", "authorization was canceled — return to Discord and hit verify again.", False)
                    self._reply(body, 400, {"Content-Type": "text/html; charset=utf-8"})
                    return
                if not oauth_enabled():
                    body = oauth_page("verify unavailable", "OAuth2 verify isn't configured yet — ping staff.", False)
                    self._reply(body, 503, {"Content-Type": "text/html; charset=utf-8"})
                    return
                status, headers, body = oauth_callback(code, state)
                self._reply(body.encode("utf-8") if isinstance(body, str) else body, status, headers)
                return
            payload = {"status": "online", "service": "vny-hub-bot"}
            self._reply(json.dumps(payload).encode("utf-8"))

        def do_HEAD(self) -> None:
            payload = {"status": "online"}
            self._reply(json.dumps(payload).encode("utf-8"))

        def log_message(self, *args) -> None:
            pass

    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"health server on 0.0.0.0:{port} (/health)")


# ---------------------------------------------------------------- dashboard telemetry
DASHBOARD_URL = (os.getenv("DASHBOARD_URL") or "").strip().rstrip("/")
DASHBOARD_INGEST_SECRET = (os.getenv("DASHBOARD_INGEST_SECRET") or "").strip()


def _iso_dt(dt) -> Optional[str]:
    if not dt:
        return None
    try:
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except Exception:
        return None


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _flag_int(value) -> int:
    try:
        return int(getattr(value, "value", value) or 0)
    except Exception:
        return 0


def _asset_hash(asset) -> Optional[str]:
    if not asset:
        return None
    if isinstance(asset, str):
        return asset or None
    key = getattr(asset, "key", None)
    if key:
        return str(key)
    raw = str(asset)
    if raw.startswith("http") and "/" in raw:
        tail = raw.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
        return tail or None
    return raw or None


def _user_payload(user) -> dict:
    if not user:
        return {}
    avatar = getattr(user, "avatar", None)
    banner = getattr(user, "banner", None)
    decor = getattr(user, "avatar_decoration_data", None)
    decor_out = None
    if decor is not None:
        decor_out = {
            "asset": getattr(decor, "asset", None) or (decor.get("asset") if isinstance(decor, dict) else None),
            "sku_id": str(getattr(decor, "sku_id", "") or (decor.get("sku_id") if isinstance(decor, dict) else "") or "") or None,
        }
    clan = getattr(user, "clan", None)
    primary_guild = getattr(user, "primary_guild", None)
    return {
        "id": str(getattr(user, "id", "")),
        "username": getattr(user, "username", "") or "",
        "global_name": getattr(user, "global_name", None),
        "discriminator": getattr(user, "discriminator", None) or "0",
        "avatar": _asset_hash(avatar),
        "banner": _asset_hash(banner),
        "accent_color": getattr(user, "accent_color", None),
        "bot": bool(getattr(user, "bot", False)),
        "system": bool(getattr(user, "system", False)),
        "public_flags": _flag_int(getattr(user, "public_flags", 0)),
        "flags": _flag_int(getattr(user, "flags", 0)),
        "avatar_decoration_data": decor_out,
        "clan": clan if isinstance(clan, (dict, type(None))) else None,
        "primary_guild": primary_guild if isinstance(primary_guild, (dict, type(None))) else None,
    }


def _member_payload(member) -> dict:
    if not member:
        return {}
    guild_avatar = getattr(member, "guild_avatar", None)
    timeout = getattr(member, "timed_out_until", None) or getattr(member, "communication_disabled_until", None)
    return {
        "user": _user_payload(getattr(member, "user", member)),
        "roles": [str(getattr(r, "id", r)) for r in (getattr(member, "roles", None) or [])],
        "nick": getattr(member, "nick", None),
        "avatar": _asset_hash(guild_avatar),
        "joined_at": _iso_dt(getattr(member, "joined_at", None)),
        "premium_since": _iso_dt(getattr(member, "premium_since", None)),
        "communication_disabled_until": _iso_dt(timeout),
        "pending": bool(getattr(member, "pending", False)),
        "deaf": bool(getattr(member, "deaf", False)),
        "mute": bool(getattr(member, "mute", False)),
        "flags": _flag_int(getattr(member, "flags", 0)),
        "display_name": getattr(member, "display_name", None),
    }


def _assets_payload(assets) -> Optional[dict]:
    if not assets:
        return None
    return {
        "large_image": getattr(assets, "large_image", None),
        "large_text": getattr(assets, "large_text", None),
        "small_image": getattr(assets, "small_image", None),
        "small_text": getattr(assets, "small_text", None),
    }


def _emoji_payload(emoji) -> Optional[dict]:
    if not emoji:
        return None
    if isinstance(emoji, str):
        return {"name": emoji, "id": None, "animated": False}
    return {
        "id": str(getattr(emoji, "id", "") or "") or None,
        "name": getattr(emoji, "name", None),
        "animated": bool(getattr(emoji, "animated", False)),
    }


def _timestamp_payload(ts) -> Optional[dict]:
    if not ts:
        return None
    return {"start": _iso_dt(getattr(ts, "start", None)), "end": _iso_dt(getattr(ts, "end", None))}


def _activity_payload(activity) -> dict:
    return {
        "name": getattr(activity, "name", None),
        "type": _flag_int(getattr(activity, "type", None)),
        "url": getattr(activity, "url", None),
        "details": getattr(activity, "details", None),
        "state": getattr(activity, "state", None),
        "application_id": str(getattr(activity, "application_id", "") or "") or None,
        "assets": _assets_payload(getattr(activity, "assets", None)),
        "emoji": _emoji_payload(getattr(activity, "emoji", None)),
        "timestamps": _timestamp_payload(getattr(activity, "timestamps", None)),
        "flags": _flag_int(getattr(activity, "flags", 0)),
        "created_at": _iso_dt(getattr(activity, "created_at", None)),
        "sync_id": getattr(activity, "sync_id", None),
        "session_id": getattr(activity, "session_id", None),
        "buttons": list(getattr(activity, "buttons", None) or []),
    }


def _presence_payload(member) -> dict:
    activities = []
    for a in (getattr(member, "activities", None) or []):
        try:
            activities.append(_activity_payload(a))
        except Exception:
            continue
    client = {}
    for key in ("desktop", "mobile", "web"):
        val = getattr(member, f"{key}_status", None)
        if val is not None:
            client[key] = str(val)
    return {
        "status": str(getattr(member, "status", "offline")),
        "client_status": client,
        "activities": activities,
        "updated_at": _iso_now(),
    }


def _attachment_payload(att) -> dict:
    return {
        "id": str(getattr(att, "id", "")),
        "filename": getattr(att, "filename", None),
        "size": getattr(att, "size", None),
        "url": getattr(att, "url", None),
        "proxy_url": getattr(att, "proxy_url", None),
        "content_type": getattr(att, "content_type", None),
        "description": getattr(att, "description", None),
        "width": getattr(att, "width", None),
        "height": getattr(att, "height", None),
        "spoiler": bool(getattr(att, "is_spoiler", lambda: False)()) if callable(getattr(att, "is_spoiler", None)) else bool(getattr(att, "spoiler", False)),
    }


def _sticker_payload(sticker) -> dict:
    return {
        "id": str(getattr(sticker, "id", "")),
        "name": getattr(sticker, "name", None),
        "format": _flag_int(getattr(sticker, "format", 0)),
        "url": getattr(sticker, "url", None),
    }


def _embed_payload(embed) -> dict:
    try:
        return embed.to_dict()
    except Exception:
        return {"title": getattr(embed, "title", None), "description": getattr(embed, "description", None)}


def _reaction_payload(reaction) -> dict:
    emoji = getattr(reaction, "emoji", None)
    return {
        "count": getattr(reaction, "count", None),
        "me": bool(getattr(reaction, "me", False)),
        "emoji": str(emoji) if emoji is not None else None,
        "emoji_data": _emoji_payload(emoji),
    }


def _message_payload(msg) -> dict:
    guild = getattr(msg, "guild", None)
    channel = getattr(msg, "channel", None)
    payload = {
        "id": str(msg.id),
        "guild_id": str(guild.id) if guild else None,
        "channel_id": str(channel.id) if channel else None,
        "author": _user_payload(getattr(msg, "author", None)),
        "content": getattr(msg, "content", "") or "",
        "timestamp": _iso_dt(getattr(msg, "created_at", None)),
        "edited_timestamp": _iso_dt(getattr(msg, "edited_at", None)),
        "type": _flag_int(getattr(msg, "type", 0)),
        "flags": _flag_int(getattr(msg, "flags", 0)),
        "pinned": bool(getattr(msg, "pinned", False)),
        "tts": bool(getattr(msg, "tts", False)),
        "mention_everyone": bool(getattr(msg, "mention_everyone", False)),
        "mentions": [_user_payload(m) for m in (getattr(msg, "mentions", None) or [])],
        "mention_roles": [str(getattr(r, "id", r)) for r in (getattr(msg, "role_mentions", None) or [])],
        "attachments": [_attachment_payload(a) for a in (getattr(msg, "attachments", None) or [])],
        "embeds": [_embed_payload(e) for e in (getattr(msg, "embeds", None) or [])],
        "stickers": [_sticker_payload(s) for s in (getattr(msg, "stickers", None) or [])],
        "reactions": [_reaction_payload(r) for r in (getattr(msg, "reactions", None) or [])],
    }
    ref = getattr(msg, "reference", None)
    if ref is not None:
        payload["message_reference"] = {
            "message_id": str(ref.message_id) if getattr(ref, "message_id", None) else None,
            "channel_id": str(ref.channel_id) if getattr(ref, "channel_id", None) else None,
            "guild_id": str(ref.guild_id) if getattr(ref, "guild_id", None) else None,
            "type": _flag_int(getattr(ref, "type", 0)),
        }
    thread = getattr(msg, "thread", None)
    if thread is not None:
        payload["thread"] = {"id": str(getattr(thread, "id", ""))}
    interaction = getattr(msg, "interaction", None)
    if interaction is not None:
        payload["interaction"] = {
            "id": str(getattr(interaction, "id", "")),
            "type": _flag_int(getattr(interaction, "type", 0)),
            "name": getattr(interaction, "name", None),
            "user": _user_payload(getattr(interaction, "user", None)),
        }
    comps = getattr(msg, "components", None)
    if comps:
        out = []
        for comp in comps:
            try:
                out.append(comp.to_dict())
            except Exception:
                pass
        if out:
            payload["components"] = out
    return payload


class DashboardReporter:
    """Batches bot events and posts them to the VNY dashboard Worker."""

    def __init__(self, url: str, secret: str, flush_s: float = 2.0, batch_size: int = 60, max_queue: int = 8000):
        self.url = (url or "").strip().rstrip("/")
        self.secret = (secret or "").strip()
        self.flush_s = flush_s
        self.batch_size = batch_size
        self.max_queue = max_queue
        self._queue: list[dict] = []
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = False
        self.enabled = bool(self.url and self.secret)
        self._dropped = 0
        if self.enabled:
            threading.Thread(target=self._run, name="dashboard-reporter", daemon=True).start()

    def emit(self, kind: str, **fields) -> None:
        if not self.enabled:
            return
        ev = {"kind": kind, "ts": _iso_now()}
        ev.update(fields)
        with self._lock:
            if len(self._queue) >= self.max_queue:
                self._queue.pop(0)
                self._dropped += 1
            self._queue.append(ev)
        self._wake.set()

    @staticmethod
    def _json_safe(value):
        if isinstance(value, float):
            return value if math.isfinite(value) else None
        if isinstance(value, dict):
            return {str(k): DashboardReporter._json_safe(v) for k, v in value.items()}
        if isinstance(value, (list, tuple, set)):
            return [DashboardReporter._json_safe(v) for v in value]
        return value

    def _post(self, events: list[dict]) -> tuple[int, str]:
        safe_events = self._json_safe(events)
        body = json.dumps({"events": safe_events}, separators=(",", ":"), default=str, allow_nan=False).encode("utf-8")
        req = urllib.request.Request(
            self.url + "/api/ingest", data=body, method="POST",
            headers={"Content-Type": "application/json", "X-Ingest-Secret": self.secret, "User-Agent": "vny-bot-reporter"},
        )
        with urllib.request.urlopen(req, timeout=25) as res:
            return res.status, res.read().decode("utf-8", "replace")

    def _run(self) -> None:
        while not self._stop:
            try:
                self._wake.wait(timeout=self.flush_s)
                self._wake.clear()
                while True:
                    with self._lock:
                        if not self._queue:
                            break
                        batch = self._queue[:self.batch_size]
                        del self._queue[:self.batch_size]
                    for attempt in range(4):
                        try:
                            status, text = self._post(batch)
                            if status == 200:
                                break
                            print(f"dashboard ingest status {status}: {text[:180]}", flush=True)
                        except Exception as exc:
                            if attempt == 3:
                                print(f"dashboard ingest failed: {exc!r}", flush=True)
                        time.sleep(min(2 ** attempt, 8))
                time.sleep(0.05)
            except Exception as exc:
                print(f"dashboard reporter loop error: {exc!r}", flush=True)
                time.sleep(1.0)

    def post_sync(self, messages: bool = False) -> None:
        if not self.enabled:
            return

        def worker() -> None:
            try:
                req = urllib.request.Request(
                    self.url + ("/api/internal/sync" if messages else "/api/internal/sync?messages=0"),
                    data=b"{}", method="POST",
                    headers={"Content-Type": "application/json", "X-Ingest-Secret": self.secret, "User-Agent": "vny-bot-sync"},
                )
                with urllib.request.urlopen(req, timeout=180) as res:
                    data = json.loads(res.read().decode("utf-8") or "{}")
                print(f"dashboard startup sync: {data.get('members')} members, {data.get('roles')} roles, {data.get('channels')} channels", flush=True)
            except Exception as exc:
                print(f"dashboard startup sync failed: {exc!r}", flush=True)

        threading.Thread(target=worker, name="dashboard-sync", daemon=True).start()


# ---------------------------------------------------------------- bot client
class VnyBot(commands.Bot):
    def __init__(self, setup_only: bool, members: bool, presences: bool = True,
                 message_content: bool = True):
        intents = discord.Intents.default()
        intents.members = members
        intents.presences = presences
        intents.message_content = message_content
        super().__init__(command_prefix="vny!", intents=intents, help_command=None)
        self.setup_only = setup_only
        self.members_intent = members
        self.presences_intent = presences
        self.message_content_intent = message_content
        self.started_at = time.time()
        self._built = False
        self.reporter = DashboardReporter(os.getenv("DASHBOARD_URL", ""), os.getenv("DASHBOARD_INGEST_SECRET", ""))
        self._heartbeat_task: Optional[asyncio.Task] = None
        self._role_sync_task: Optional[asyncio.Task] = None

    async def setup_hook(self) -> None:
        register_commands(self)
        self.add_view(VerifyView())
        self.add_view(StaffPanelView())
        self.reporter.post_sync()
        if self._heartbeat_task is None:
            self._heartbeat_task = asyncio.create_task(self._heartbeat_loop())
        if self._role_sync_task is None:
            self._role_sync_task = asyncio.create_task(self._role_sync_loop())
        guild_raw = (os.getenv("GUILD_ID") or "").strip()
        try:
            if guild_raw.isdigit():
                guild_obj = discord.Object(id=int(guild_raw))
                self.tree.copy_global_to(guild=guild_obj)
                synced = await self.tree.sync(guild=guild_obj)
                self.tree.clear_commands(guild=None)
                try:
                    await self.tree.sync()
                except discord.HTTPException:
                    pass
            else:
                synced = await self.tree.sync()
            print(f"slash commands synced: {len(synced)}", flush=True)
        except Exception as exc:
            print(f"command sync skipped: {type(exc).__name__}: {exc}", flush=True)

    async def on_ready(self) -> None:
        if self._built:
            return
        self.started_at = time.time()
        try:
            guild_id = int(os.getenv("GUILD_ID", "0"))
            guild = self.get_guild(guild_id) or await self.fetch_guild(guild_id)
            print(f"logged in as {self.user} · server: {guild.name} ({guild.id}) · {guild.member_count} members", flush=True)
            builder = Builder(guild, self)
            if self.setup_only or find_guild_channel(guild, "welcome") is None:
                await builder.build()
                print("layout done.", flush=True)
            else:
                updated = await builder.seed_texts()
                print(f"texts synced: {updated}", flush=True)
            if self.members_intent:
                try:
                    synced_roles, details = await reconcile_verified_roles(guild)
                    if synced_roles:
                        print(f"role sync: {synced_roles} member(s) updated — {'; '.join(details[:10])}", flush=True)
                    else:
                        print("role sync: all verified members have member + remnant", flush=True)
                except Exception as exc:
                    print(f"role sync error: {exc!r}", flush=True)
            self._built = True
        except Exception as exc:
            traceback.print_exception(type(exc), exc, exc.__traceback__)
            print(f"setup error: {exc!r}", flush=True)
        finally:
            if self.setup_only:
                await self.close()

    async def _role_sync_loop(self) -> None:
        while not self.is_closed():
            await asyncio.sleep(3600)
            try:
                guild_raw = os.getenv("GUILD_ID", "0") or "0"
                guild = self.get_guild(int(guild_raw)) if guild_raw.isdigit() else None
                if guild is None or not self.members_intent:
                    continue
                count, details = await reconcile_verified_roles(guild)
                if count:
                    print(f"hourly role sync: {count} member(s) updated — {'; '.join(details[:10])}", flush=True)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                print(f"hourly role sync error: {exc!r}", flush=True)

    async def on_member_join(self, member: discord.Member) -> None:
        log = find_guild_channel(member.guild, "join-log")
        if isinstance(log, discord.TextChannel):
            try:
                await log.send(embed=discord.Embed(
                    description=f"{member.mention} joined · {member.guild.member_count} members",
                    colour=discord.Colour(DIM)))
            except discord.HTTPException:
                pass
        try:
            payload = _member_payload(member)
            payload["presence"] = _presence_payload(member)
            self.reporter.emit("member_join", member=payload)
        except Exception:
            pass

    async def on_member_remove(self, member: discord.Member) -> None:
        log = find_guild_channel(member.guild, "left-log")
        if isinstance(log, discord.TextChannel):
            try:
                await log.send(embed=discord.Embed(
                    description=f"{member} left · {member.guild.member_count} members",
                    colour=discord.Colour(DIM)))
            except discord.HTTPException:
                pass
        try:
            self.reporter.emit("member_leave", user=_user_payload(member), member=_member_payload(member))
        except Exception:
            pass

    async def _heartbeat_loop(self) -> None:
        while not self.is_closed():
            try:
                guild_raw = os.getenv("GUILD_ID", "0") or "0"
                guild = self.get_guild(int(guild_raw)) if guild_raw.isdigit() else None
                self.reporter.emit(
                    "heartbeat", online=True,
                    latency_ms=latency_ms(self),
                    uptime_s=round(time.time() - self.started_at),
                    guilds=len(self.guilds),
                    members=(guild.member_count if guild else None),
                    bot_user=_user_payload(self.user),
                )
            except Exception:
                pass
            await asyncio.sleep(30)

    # ---- dashboard telemetry hooks
    async def on_message(self, message) -> None:
        try:
            if message.guild is not None and getattr(message.guild, "id", None) is not None:
                self.reporter.emit("message", message=_message_payload(message),
                                   channel_name=getattr(getattr(message, "channel", None), "name", None))
        except Exception:
            pass
        await self.process_commands(message)

    async def on_message_edit(self, before, after) -> None:
        try:
            self.reporter.emit(
                "message_edit", message=_message_payload(after),
                channel_name=getattr(getattr(after, "channel", None), "name", None),
                changes={"content": {"before": (getattr(before, "content", "") or "")[:600],
                                     "after": (getattr(after, "content", "") or "")[:600]}},
            )
        except Exception:
            pass

    async def on_raw_message_delete(self, payload) -> None:
        try:
            cached = payload.cached_message
            if cached is not None:
                msg = _message_payload(cached)
            else:
                msg = {"id": str(payload.message_id), "channel_id": str(payload.channel_id),
                       "guild_id": str(payload.guild_id) if payload.guild_id else None}
            channel = self.get_channel(payload.channel_id)
            self.reporter.emit("message_delete", message=msg,
                               channel_name=getattr(channel, "name", None))
        except Exception:
            pass

    async def on_raw_bulk_message_delete(self, payload) -> None:
        try:
            channel = self.get_channel(payload.channel_id)
            self.reporter.emit(
                "bulk_message_delete", ids=[str(x) for x in payload.message_ids],
                channel_id=str(payload.channel_id), guild_id=str(payload.guild_id) if payload.guild_id else None,
                channel_name=getattr(channel, "name", None),
            )
        except Exception:
            pass

    async def on_member_update(self, before, after) -> None:
        try:
            changes = {}
            b_roles = {r.id for r in (before.roles or [])}
            a_roles = {r.id for r in (after.roles or [])}
            if b_roles != a_roles:
                changes["roles"] = {"added": [str(x) for x in a_roles - b_roles],
                                    "removed": [str(x) for x in b_roles - a_roles]}
            if before.nick != after.nick:
                changes["nick"] = {"before": before.nick, "after": after.nick}
            if getattr(before, "timed_out_until", None) != getattr(after, "timed_out_until", None):
                changes["timed_out_until"] = {"before": _iso_dt(getattr(before, "timed_out_until", None)),
                                              "after": _iso_dt(getattr(after, "timed_out_until", None))}
            if before.premium_since != after.premium_since:
                changes["premium_since"] = {"before": _iso_dt(before.premium_since), "after": _iso_dt(after.premium_since)}
            if before.pending != after.pending:
                changes["pending"] = {"before": before.pending, "after": after.pending}
            if before.flags != after.flags:
                changes["flags"] = {"before": _flag_int(before.flags), "after": _flag_int(after.flags)}
            payload = _member_payload(after)
            payload["presence"] = _presence_payload(after)
            self.reporter.emit("member_update", member=payload, changes=changes)
        except Exception:
            pass

    async def on_user_update(self, before, after) -> None:
        try:
            changes = {}
            for key in ("username", "global_name", "discriminator", "avatar", "banner", "accent_color"):
                b, a = getattr(before, key, None), getattr(after, key, None)
                if b != a:
                    changes[key] = {"before": str(b) if b is not None else None, "after": str(a) if a is not None else None}
            self.reporter.emit("user_update", user=_user_payload(after), changes=changes)
        except Exception:
            pass

    async def on_presence_update(self, before, after) -> None:
        try:
            p = _presence_payload(after)
            self.reporter.emit("presence_update", user_id=str(after.id), status=p["status"],
                               client_status=p["client_status"], activities=p["activities"])
        except Exception:
            pass

    async def on_voice_state_update(self, member, before, after) -> None:
        try:
            ch = after.channel or before.channel
            self.reporter.emit(
                "voice_state", user_id=str(member.id),
                guild_id=str(member.guild.id) if member.guild else None,
                before_channel_id=str(before.channel.id) if before.channel else None,
                after_channel_id=str(after.channel.id) if after.channel else None,
                channel_name=getattr(ch, "name", None),
                self_mute=after.self_mute, self_deaf=after.self_deaf, mute=after.mute, deaf=after.deaf,
                streaming=bool(getattr(after, "self_stream", False)), self_video=after.self_video,
                suppress=after.suppress,
                request_to_speak_timestamp=_iso_dt(getattr(after, "request_to_speak_timestamp", None)),
            )
        except Exception:
            pass

    async def _reaction_event(self, kind: str, reaction, user) -> None:
        try:
            msg = getattr(reaction, "message", None)
            ch = getattr(msg, "channel", None)
            self.reporter.emit(
                kind, user_id=str(user.id) if user else None,
                channel_id=str(ch.id) if ch else None,
                message_id=str(msg.id) if msg else None,
                author_id=str(msg.author.id) if msg and getattr(msg, "author", None) else None,
                emoji=str(reaction.emoji), emoji_data=_emoji_payload(reaction.emoji),
                count=getattr(reaction, "count", None),
            )
        except Exception:
            pass

    async def on_reaction_add(self, reaction, user) -> None:
        await self._reaction_event("reaction_add", reaction, user)

    async def on_reaction_remove(self, reaction, user) -> None:
        await self._reaction_event("reaction_remove", reaction, user)

    async def on_interaction(self, interaction) -> None:
        try:
            data = interaction.data if isinstance(interaction.data, dict) else {}
            cmd = getattr(interaction.command, "name", None) if getattr(interaction, "command", None) else data.get("name")
            self.reporter.emit(
                "interaction", user_id=str(interaction.user.id) if interaction.user else None,
                channel_id=str(interaction.channel_id) if interaction.channel_id else None,
                guild_id=str(interaction.guild_id) if interaction.guild_id else None,
                command=cmd, custom_id=data.get("custom_id"),
                component_type=data.get("component_type"), values=data.get("values"),
            )
        except Exception:
            pass

    async def on_member_ban(self, guild, user) -> None:
        try:
            self.reporter.emit("ban", guild_id=str(guild.id), user=_user_payload(user))
        except Exception:
            pass

    async def on_member_unban(self, guild, user) -> None:
        try:
            self.reporter.emit("unban", guild_id=str(guild.id), user=_user_payload(user))
        except Exception:
            pass

    async def on_guild_channel_create(self, channel) -> None:
        self.reporter.emit("channel_create", data={"id": str(channel.id), "name": channel.name, "type": _flag_int(getattr(channel, "type", 0))})

    async def on_guild_channel_update(self, before, after) -> None:
        try:
            self.reporter.emit("channel_update", data={
                "id": str(after.id), "name": after.name, "type": _flag_int(getattr(after, "type", 0)),
                "name_before": before.name, "parent_id": str(after.parent_id) if after.parent_id else None,
            })
        except Exception:
            pass

    async def on_guild_channel_delete(self, channel) -> None:
        self.reporter.emit("channel_delete", data={"id": str(channel.id), "name": channel.name})

    async def on_guild_role_create(self, role) -> None:
        self.reporter.emit("role_create", data={"id": str(role.id), "name": role.name, "color": role.color.value})

    async def on_guild_role_update(self, before, after) -> None:
        try:
            changes = {}
            for key in ("name", "color", "hoist", "mentionable", "position"):
                b, a = getattr(before, key, None), getattr(after, key, None)
                if b != a:
                    changes[key] = {"before": str(b), "after": str(a)}
            self.reporter.emit("role_update", data={"id": str(after.id), "name": after.name, "changes": changes})
        except Exception:
            pass

    async def on_guild_role_delete(self, role) -> None:
        self.reporter.emit("role_delete", data={"id": str(role.id), "name": role.name})

    async def on_guild_update(self, before, after) -> None:
        try:
            self.reporter.emit("guild_update", data={"id": str(after.id), "name": after.name, "description": after.description})
        except Exception:
            pass


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    logging.basicConfig(level=logging.INFO, stream=sys.stdout,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", action="store_true", help="print the layout and exit")
    parser.add_argument("--setup-only", action="store_true", help="build and disconnect")
    parser.add_argument("--web", action="store_true", help="serve /health on $PORT")
    args = parser.parse_args()

    if args.plan:
        print(plan())
        return

    load_env()
    token = (os.getenv("BOT_TOKEN") or os.getenv("DISCORD_BOT_TOKEN") or "").strip()
    guild_raw = (os.getenv("GUILD_ID") or os.getenv("DISCORD_GUILD_ID") or "").strip()
    if not token:
        sys.exit("BOT_TOKEN missing — copy .env.example to .env and fill it in")
    if not guild_raw.isdigit():
        sys.exit("GUILD_ID missing — right click your server, copy server id (developer mode on)")
    os.environ["GUILD_ID"] = guild_raw

    if args.web or os.getenv("PORT"):
        start_health_server(int(os.getenv("PORT", "3000")))

    bot = VnyBot(setup_only=args.setup_only, members=True)
    _BOT_STATE["bot"] = bot
    bot.run(token, log_handler=None)


if __name__ == "__main__":
    try:
        main()
    except discord.PrivilegedIntentsRequired:
        print("privileged intents are off in the portal — retrying without members/presences/message content", flush=True)
        print("(enable them under Bot -> Privileged Gateway Intents for full telemetry)", flush=True)
        token = (os.getenv("BOT_TOKEN") or os.getenv("DISCORD_BOT_TOKEN") or "").strip()
        bot = VnyBot(setup_only="--setup-only" in sys.argv, members=False,
                     presences=False, message_content=False)
        _BOT_STATE["bot"] = bot
        try:
            bot.run(token, log_handler=None)
        except discord.LoginFailure:
            sys.exit("discord rejected the token — reset it in the developer portal")
    except discord.LoginFailure:
        sys.exit("discord rejected the token — reset it in the developer portal")
