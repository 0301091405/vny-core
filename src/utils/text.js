// Embeds turn [text](address) into a link that hides where it goes. In a post by
// the bot that looks official, so the address stays visible instead.
export const plainLinks = (text) => text.replaceAll('](', ']\u200b(');
