export function getConfig() {
  return {
    YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY || null,
    NOTION_TOKEN: process.env.NOTION_TOKEN || null,
    NOTION_DATABASE_ID: process.env.NOTION_DATABASE_ID || null,
    CHANNEL_HANDLE: process.env.CHANNEL_HANDLE || '@isogreenromania',
    FB_PAGE_ID: process.env.FB_PAGE_ID || null,
    FB_PAGE_ACCESS_TOKEN: process.env.FB_PAGE_ACCESS_TOKEN || null,
    ZERNIO_API_KEY: process.env.ZERNIO_API_KEY || null,
    ZERNIO_TIKTOK_ACCOUNT_ID: process.env.ZERNIO_TIKTOK_ACCOUNT_ID || null,
    CHANNEL_STATS_DATABASE_ID: process.env.CHANNEL_STATS_DATABASE_ID || null,
    MONTHLY_VIEWS_DATABASE_ID: process.env.MONTHLY_VIEWS_DATABASE_ID || null,
    DAILY_VIEWS_DATABASE_ID: process.env.DAILY_VIEWS_DATABASE_ID || null,
    FOLLOWER_SNAPSHOTS_DATABASE_ID: process.env.FOLLOWER_SNAPSHOTS_DATABASE_ID || null,
    YOUTUBE_OAUTH_CLIENT_ID: process.env.YOUTUBE_OAUTH_CLIENT_ID || null,
    YOUTUBE_OAUTH_CLIENT_SECRET: process.env.YOUTUBE_OAUTH_CLIENT_SECRET || null,
    YOUTUBE_REFRESH_TOKEN: process.env.YOUTUBE_REFRESH_TOKEN || null,
    CLIENT_SLUG: process.env.CLIENT_SLUG || 'isogreen',
    CLIENT_NAME: process.env.CLIENT_NAME || 'ISOGREEN',
    // Only used for the clients in src/private.js - the key in their page's link.
    PAGE_KEY: process.env.PAGE_KEY || null,
    // Optional extra masthead button on the dashboard (relative or absolute URL), e.g. the client's review board.
    REVIEW_LINK_URL: process.env.REVIEW_LINK_URL || '',
    NOTION_FILTER_TIP: process.env.NOTION_FILTER_TIP !== 'false',
    // multi_select (default, matches ISOGREEN/Miradex's "Tip" property) or
    // select - Darcom Energy's "Tip" is a plain single select instead, so
    // its sync sets this to 'select' (see buildShortsFilter in notion.js).
    TIP_PROPERTY_TYPE: process.env.TIP_PROPERTY_TYPE || 'multi_select',
    // Dashboard-only (does not change what the sync passes write): when true,
    // the dashboard splits one shared content database by "Tip" - the Shorts
    // sections show rows whose Tip is empty or "Short" (so Long/Static rows
    // no longer leak in), and the "Every Long" section is filled from rows
    // with Tip = "Long" in that same database. Used for clients whose Short
    // and Long content live together (Miradex's Content Database, Darcom).
    DASHBOARD_SPLIT_BY_TIP: process.env.DASHBOARD_SPLIT_BY_TIP === 'true',
    YT_FIELD_NAME: process.env.YT_FIELD_NAME || 'YouTube',
    FB_FIELD_NAME: process.env.FB_FIELD_NAME || 'Facebook',
    IG_FIELD_NAME: process.env.IG_FIELD_NAME || 'Instagram',
    TT_FIELD_NAME: process.env.TT_FIELD_NAME || 'TikTok',

    // --- Optional: Long Form content (YouTube-only, no Shorts/Tip filter) ---
    // Omit to skip - only Miradex has a separate Long Form database today.
    LONG_FORM_NOTION_DATABASE_ID: process.env.LONG_FORM_NOTION_DATABASE_ID || null,
    LONG_FORM_YT_FIELD_NAME: process.env.LONG_FORM_YT_FIELD_NAME || 'YT Views',
    // Own dedicated field name/window (not the plain RETENTION_WINDOW_* pair
    // below) so the dashboard-build phase - which reads Notion with the
    // top-level cfg, not the sync phase's lfCfg override - always knows
    // where to find Long Form's retention number regardless of what the
    // main client's own RETENTION_WINDOW_SECONDS happens to be set to.
    LONG_FORM_RETENTION_WINDOW_SECONDS: process.env.LONG_FORM_RETENTION_WINDOW_SECONDS ? Number(process.env.LONG_FORM_RETENTION_WINDOW_SECONDS) : 30,
    LONG_FORM_RETENTION_FIELD_NAME: process.env.LONG_FORM_RETENTION_FIELD_NAME || 'YT Retention @30s',

    // How many seconds into the video pickRetentionAtWindow (youtube.js)
    // samples, and which Notion property that number gets written to.
    // Defaults match Shorts' own "hook" convention (3s) so every existing
    // client is unaffected; Long Form's sync pass in sync.js overrides both
    // to a longer, more meaningful checkpoint - see that override's comment
    // for why 3s doesn't transfer to multi-minute content.
    RETENTION_WINDOW_SECONDS: process.env.RETENTION_WINDOW_SECONDS ? Number(process.env.RETENTION_WINDOW_SECONDS) : 3,
    RETENTION_WINDOW_FIELD_NAME: process.env.RETENTION_WINDOW_FIELD_NAME || 'YT Retention @3s',

    // Rejects a YouTube match (cached or fresh) whose real duration comes in
    // under this many seconds - unset (0/falsy) means no filtering, which is
    // every existing client's behavior. Long Form's sync pass sets this to
    // 60: Long Form rows have no "Text" property to disambiguate same-day
    // candidates (see matchContent in notion.js), so a same-day Short can
    // otherwise get picked as a false match via the date-only fallback.
    MIN_VIDEO_DURATION_SECONDS: process.env.MIN_VIDEO_DURATION_SECONDS ? Number(process.env.MIN_VIDEO_DURATION_SECONDS) : 0,

    // When true, every synced row's Notion "Name" (title property) gets
    // overwritten with the matched video's real, currently-published
    // YouTube title - off by default (Shorts' internal working titles are
    // deliberately left alone); Long Form's sync pass turns this on.
    SYNC_TITLE_FROM_YOUTUBE: process.env.SYNC_TITLE_FROM_YOUTUBE === 'true'
  };
}

export function requireConfig(cfg) {
  if (!cfg.YOUTUBE_API_KEY || !cfg.NOTION_TOKEN || !cfg.NOTION_DATABASE_ID) {
    throw new Error('Missing required env vars. Set YOUTUBE_API_KEY, NOTION_TOKEN, NOTION_DATABASE_ID (see .env.example).');
  }
}

export var NOTION_VERSION = '2022-06-28';
export var GRAPH_API_VERSION = 'v25.0';
export var TEXT_MATCH_THRESHOLD = 0.32;
export var TEXT_MARGIN = 0.06;
export var UNMATCHED_SUMMARY_CAP = 20;
