import app.kantahan.KantahanServer;

import java.io.File;
import java.io.FileInputStream;

/** Runs the Android app's Java server on a PC for testing: java DevMain <kantahan folder> <data dir> <port> */
public class DevMain {
    public static void main(String[] args) throws Exception {
        File root = new File(args[0]);
        File data = new File(args[1]);
        int port = Integer.parseInt(args[2]);
        KantahanServer s = new KantahanServer(port, path -> new FileInputStream(new File(root, path)),
                data, new File(data, "media"), msg -> System.out.println("[kantahan] " + msg));
        s.start();
        Thread.currentThread().join();
    }
}
