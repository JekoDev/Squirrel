package de.leafypaw.squirrel;

public final class ServerOriginTest {
    public static void main(String[] args) {
        ServerOrigin site = ServerOrigin.parse(" HTTPS://Example.org:443/ ");
        if (!site.allows("https://example.org/items?search=a%20b#stock")
                || site.allows("https://example.org:8443") || site.allows("https://example.org.evil.com")
                || site.allows("https://example.org@evil.com/") || site.allows(null)
                || !ServerOrigin.parse("https://example.org:8443").allows("https://EXAMPLE.org:8443/api")) {
            throw new AssertionError("Origin mismatch");
        }
        for (String invalid : new String[]{"file:///a","javascript:alert(1)","http://example.org",
            "https://example.org:0","https://example.org:65536","https://example.org/path","https://example.org?",
            "https://example.org#","https://user@example.org","https://example.org%2f","https://example.org\\@evil.com"}) {
            try { ServerOrigin.parse(invalid); throw new AssertionError(invalid); }
            catch (IllegalArgumentException expected) { }
        }
    }
}
