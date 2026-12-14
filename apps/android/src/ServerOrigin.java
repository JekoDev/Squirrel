package de.leafypaw.squirrel;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

final class ServerOrigin {
    private static final Pattern AUTHORITY = Pattern.compile("[a-zA-Z0-9.-]+(?::[0-9]{1,5})?");
    final String url;

    private ServerOrigin(String value) { url = value; }

    private static String authority(URI uri) {
        String raw = uri.getRawAuthority();
        String host = uri.getHost();
        int port = uri.getPort();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || host == null || raw == null ||
                !AUTHORITY.matcher(raw).matches() || host.endsWith(".") || port == 0 || port > 65535) {
            throw new IllegalArgumentException("Invalid server");
        }
        return "https://" + host.toLowerCase(Locale.ROOT) + (port == -1 || port == 443 ? "" : ":" + port);
    }

    static ServerOrigin parse(String address) {
        URI uri = URI.create(address.trim());
        String path = uri.getRawPath();
        if (path == null || (!path.isEmpty() && !path.equals("/")) ||
                uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new IllegalArgumentException("Expected an origin");
        }
        return new ServerOrigin(authority(uri));
    }

    boolean allows(String target) {
        try {
            return target != null && url.equals(authority(URI.create(target)));
        } catch (IllegalArgumentException ex) { return false; }
    }
}
