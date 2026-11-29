/** User-typed search text matched literally, never as a pattern. */
export const searchRegex = (text: string): RegExp => new RegExp(text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
