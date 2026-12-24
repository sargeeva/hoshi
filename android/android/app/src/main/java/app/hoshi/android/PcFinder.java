package app.hoshi.android;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/**
 * Asks the network which PCs run Hoshi (the desktop's main/pcSync.ts answers),
 * so pairing with a code needs no address.
 */
final class PcFinder {

    private static final int PORT = 47822;
    private static final byte[] QUESTION = "hoshi-sync?".getBytes(StandardCharsets.UTF_8);

    private PcFinder() {}

    private static Set<InetAddress> broadcastAddresses() throws IOException {
        Set<InetAddress> result = new LinkedHashSet<>();
        result.add(InetAddress.getByName("255.255.255.255"));
        for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!network.isUp() || network.isLoopback()) continue;
            for (InterfaceAddress address : network.getInterfaceAddresses()) {
                if (address.getBroadcast() != null) result.add(address.getBroadcast());
            }
        }
        return result;
    }

    private static void ask(DatagramSocket socket) throws IOException {
        for (InetAddress address : broadcastAddresses()) {
            try {
                socket.send(new DatagramPacket(QUESTION, QUESTION.length, address, PORT));
            } catch (IOException ignored) {
                // that network doesn't allow it; the others may
            }
        }
    }

    /** the answers (JSON text) by the address they came from; takes waitMs */
    static Map<String, String> find(int waitMs) throws IOException {
        Map<String, String> answers = new LinkedHashMap<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            long start = System.nanoTime();
            boolean askedAgain = false;
            ask(socket);
            byte[] buffer = new byte[2048];
            while (true) {
                long passed = (System.nanoTime() - start) / 1_000_000;
                if (passed >= waitMs) break;
                if (!askedAgain && passed > 500) {
                    ask(socket);
                    askedAgain = true;
                }
                socket.setSoTimeout((int) Math.max(1, Math.min(250, waitMs - passed)));
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                String text = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
                answers.put(packet.getAddress().getHostAddress(), text);
            }
        }
        return answers;
    }
}
