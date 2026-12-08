package com.stirixo.sobelpdf;

import android.content.Intent;
import android.net.Uri;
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
