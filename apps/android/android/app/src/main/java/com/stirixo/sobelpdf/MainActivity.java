package com.stirixo.sobelpdf;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.JavascriptInterface;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * "Share to sobelpdf" delivers the PDF in EXTRA_STREAM, while "Open with" puts it
 * in the intent data. Normalise the first into the second so the web app only
 * has to handle one case (Capacitor's App plugin reports the intent data).
 */
public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    normalise(getIntent());
    super.onCreate(savedInstanceState);
    // Lets the web app ask for the display name of the PDF it was handed (a
    // content:// URI has no file name in it). Read-only, and only for URIs this
    // app was granted access to.
    getBridge().getWebView().addJavascriptInterface(new NameLookup(), "SobelNative");
  }

  private class NameLookup {
    @JavascriptInterface
    public String displayName(String uri) {
      try (Cursor c = getContentResolver().query(Uri.parse(uri), new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
        if (c != null && c.moveToFirst()) return c.getString(0);
      } catch (Exception ignored) {}
      return "";
    }

    @JavascriptInterface
    public boolean canRead(String uri) {
      try (java.io.InputStream in = getContentResolver().openInputStream(Uri.parse(uri))) {
        return in != null;
      } catch (Exception e) {
        return false;
      }
    }
  }

  @Override
  protected void onNewIntent(Intent intent) {
    normalise(intent);
    super.onNewIntent(intent);
  }

  private static void normalise(Intent intent) {
    if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
    Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
    if (stream == null) return;
    intent.setAction(Intent.ACTION_VIEW);
    intent.setDataAndType(stream, "application/pdf");
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
  }
}
