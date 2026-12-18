// locationContext.js
// Turns the place names the browser sends (city, region, country) into a short
// note for the AI. Only text names are used, never coordinates.

// Keep letters (any language), numbers, spaces and a few punctuation marks.
// This stops a visitor from sneaking instructions or new lines into the prompt.
const clean = v =>
    typeof v === "string"
        ? v.replace(/[^\p{L}\p{N} .,'-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60)
        : "";

export function buildLocationContext(location) {
    if (!location || typeof location !== "object") return "";

    const parts = [];
    for (const key of ["city", "region", "country"]) {
        const value = clean(location[key]);
        if (value && !parts.some(p => p.toLowerCase() === value.toLowerCase())) parts.push(value);
    }
    if (parts.length === 0) return "";

    return (
        "\n\nUSER LOCATION\n" +
        `The user chose to share where they are: ${parts.join(", ")}. ` +
        "Use it when it helps (local examples, nearby places, local context). " +
        "Do not mention it unless it is relevant, and do not claim to know a more exact place."
    );
}
