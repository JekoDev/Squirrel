package de.leafypaw.squirrel;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

final class ServerOrigin {
    private static final Pattern AUTHORITY = Pattern.compile("[a-zA-Z0-9.-]+(?::[0-9]{1,5})?");
    final String url;

    private ServerOrigin(String value) { url = value; }

    // WebView can interpret numeric hostnames as compact or non-decimal IPv4.
    // Accept only four canonical decimal components for numeric addresses.
    private static void validateHost(String host) {
        if (host.length() > 253 || host.endsWith(".")) throw new IllegalArgumentException("Invalid host");
        String last = host.substring(host.lastIndexOf('.') + 1);
        if (!last.matches("[0-9]+|0[xX][0-9a-fA-F]*")) return;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) throw new IllegalArgumentException("Expected full IPv4 address");
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) {
                throw new IllegalArgumentException("Invalid IPv4 address");
            }
        }
    }

    private static String authority(URI uri) {
        String raw = uri.getRawAuthority();
        String host = uri.getHost();
        int port = uri.getPort();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || host == null || raw == null ||
                !AUTHORITY.matcher(raw).matches() || port == 0 || port > 65535) {
            throw new IllegalArgumentException("Invalid server");
        }
        validateHost(host);
        return "https://" + host.toLowerCase(Locale.ROOT) + (port == -1 || port == 443 ? "" : ":" + port);
    }

    static ServerOrigin parse(String address) {
        URI uri = URI.create(address.trim());
        String origin = authority(uri);
        String path = uri.getRawPath();
        if (path == null || (!path.isEmpty() && !path.equals("/")) ||
                uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new IllegalArgumentException("Expected an origin");
        }
        return new ServerOrigin(origin);
    }

    boolean allows(String target) {
        try {
            return target != null && url.equals(authority(URI.create(target)));
        } catch (IllegalArgumentException ex) { return false; }
    }
}
