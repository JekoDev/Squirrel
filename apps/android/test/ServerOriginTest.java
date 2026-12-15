package de.leafypaw.squirrel;

public final class ServerOriginTest {
    public static void main(String[] args) {
        ServerOrigin site = ServerOrigin.parse(" HTTPS://Example.org:443/ ");
        if (!site.allows("https://example.org/items?search=a%20b#stock")
                || site.allows("https://example.org:8443") || site.allows("https://example.org.evil.com")
                || site.allows("https://example.org@evil.com/") || site.allows(null)
                || site.allows("http://example.org") || site.allows("https://user@example.org/path")
                || site.allows("https://example.org./") || site.allows("file:///example.org")
                || !ServerOrigin.parse("https://192.0.2.1").allows("https://192.0.2.1:443/scanner/")
                || !ServerOrigin.parse("https://stock-2.example.org").allows("https://STOCK-2.example.org/api")
                || !ServerOrigin.parse("https://example.org:8443").allows("https://EXAMPLE.org:8443/api")) {
            throw new AssertionError("Origin mismatch");
        }
        for (String invalid : new String[]{"file:///a","javascript:alert(1)","http://example.org",
            "https://example.org:0","https://example.org:65536","https://example.org/path","https://example.org?",
            "https://example.org#","https://user@example.org","https://example.org%2f","https://example.org\\@evil.com",
            "https://192.0.02.1","https://192.513","https://0xc0000201","https://3221225985",
            "https://192.0.2.256","https://example.org.","https://example.org:","https://example.org:00000"}) {
            try { ServerOrigin.parse(invalid); throw new AssertionError(invalid); }
            catch (IllegalArgumentException expected) { }
        }
    }
}
