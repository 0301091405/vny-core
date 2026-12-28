export const TICKET_CATEGORIES = {
    support: {
        key: 'support',
        label: 'Support',
        description: 'Technical help, bugs, loader issues',
        categoryName: 'TICKETS — Support',
        fields: [
            { id: 'product', label: 'Product', style: 'short', placeholder: 'Fortnite / Valorant Internal', required: true, max: 100 },
            { id: 'issue', label: 'What is the issue?', style: 'paragraph', placeholder: 'Describe the problem', required: true, max: 1000 }
        ]
    },
    purchase: {
        key: 'purchase',
        label: 'Purchase',
        description: 'Orders, licenses, payment questions',
        categoryName: 'TICKETS — Purchase',
        fields: [
            { id: 'invoice', label: 'Invoice ID or email', style: 'short', placeholder: 'Invoice # or purchase email', required: true, max: 150 },
            { id: 'product', label: 'Product', style: 'short', placeholder: 'Product you bought', required: true, max: 100 },
            { id: 'details', label: 'Details', style: 'paragraph', placeholder: 'What do you need help with?', required: true, max: 1000 }
        ]
    },
    hwid: {
        key: 'hwid',
        label: 'HWID reset',
        description: 'Hardware ID reset requests',
        categoryName: 'TICKETS — HWID Reset',
        fields: [
            { id: 'product', label: 'Product', style: 'short', placeholder: 'Fortnite / Valorant Internal', required: true, max: 100 },
            { id: 'license', label: 'License key', style: 'short', placeholder: 'XXXX-XXXX-XXXX-XXXX', required: true, max: 100 },
            { id: 'reason', label: 'Reason', style: 'paragraph', placeholder: 'PC change, hardware upgrade, etc.', required: true, max: 1000 }
        ]
    },
    media: {
        key: 'media',
        label: 'Media',
        description: 'Clips, content, media partnerships',
        categoryName: 'TICKETS — Media',
        fields: [
            { id: 'platform', label: 'Platform', style: 'short', placeholder: 'YouTube / TikTok / Twitch', required: true, max: 100 },
            { id: 'content', label: 'What are you sending?', style: 'paragraph', placeholder: 'Link, follower count, what you need', required: true, max: 1000 }
        ]
    }
};

export const PRIORITY = {
    low: { label: 'Low', color: 0x2ECC71 },
    normal: { label: 'Normal', color: 0x3362DD },
    high: { label: 'High', color: 0xE74C3C }
};

export function sanitizeChannelName(name) {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 90) || 'user';
}

export function ticketChannelName(number, username) {
    return `ticket-${String(number).padStart(4, '0')}-${sanitizeChannelName(username)}`.slice(0, 100);
}
