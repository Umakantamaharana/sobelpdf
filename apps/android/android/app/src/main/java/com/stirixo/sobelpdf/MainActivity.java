package com.stirixo.sobelpdf;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Android shell around the web app.
 *
 * - "Share to sobelpdf" delivers the PDF in EXTRA_STREAM, while "Open with" puts it
 *   in the intent data. normalise() turns the first into the second so the web app
 *   only handles one case (Capacitor's App plugin reports the intent data).
 * - window.SobelNative (NativeBridge) gives the web app what a WebView lacks: the
 *   display name of a handed-over file, a readability check, and saving / printing
 *   a PDF (WebView ignores <a download> blobs and window.print()). The web side
 *   streams the bytes in base64 chunks (fileBegin → fileChunk… → fileSave/filePrint),
 *   see packages/reader/src/platform/index.ts.
 * - System bars: Android 15+ draws every app edge to edge, and newer WebViews then lay
 *   the page out under the status bar. keepClearOfSystemBars() pads the window by the
 *   bar (and keyboard) insets instead, so the reader always sits between the bars
 *   (none in full screen, where the bars are hidden). setBarColor() paints the bars
 *   behind it in the page's colour, with dark or light icons to match. Capacitor's
 *   own SystemBars handling is off (capacitor.config.json) so the two don't compete.
 * - Full screen hides the system bars (setImmersive): Capacitor closes HTML full
 *   screen in the WebView as soon as it opens.
 * - Google sign-in for Drive sync (authorize): Google blocks its sign-in page inside
 *   WebViews, so the access token comes from Google Play services' AuthorizationClient
 *   (account picker + consent the first time, silent after that). The app is matched
 *   to its OAuth client in Google Cloud by package name + signing-key SHA-1; no client
 *   ID or secret lives here. Results go back to the page as
 *   window.__sobelAuth(id, token, error), see packages/reader/src/sync/authAndroid.ts.
 */
public class MainActivity extends BridgeActivity {
  /** Sign-in requests waiting for the account picker / consent screen. */
  private final List<String> pendingAuth = new ArrayList<>();
  private ActivityResultLauncher<IntentSenderRequest> authLauncher;

  @Override
  public void onCreate(Bundle savedInstanceState) {
    authLauncher = registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), (res) -> {
      List<String> ids = new ArrayList<>(pendingAuth);
      pendingAuth.clear();
      try {
        AuthorizationResult r = Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(res.getData());
        for (String id : ids) authReply(id, r.getAccessToken(), null);
      } catch (Exception e) {
        for (String id : ids) authReply(id, null, res.getResultCode() == RESULT_CANCELED ? "cancelled" : String.valueOf(e.getMessage()));
      }
    });
    normalise(getIntent());
    super.onCreate(savedInstanceState);
    getBridge().getWebView().addJavascriptInterface(new NativeBridge(), "SobelNative");
    keepClearOfSystemBars();
  }

  private void keepClearOfSystemBars() {
    View decor = getWindow().getDecorView();
    decor.setBackgroundColor(Color.parseColor("#1a1c22")); // the splash colour until the page reports its own
    ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
      int bars = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
      Insets b = insets.getInsets(bars);
      Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
      v.setPadding(b.left, b.top, b.right, Math.max(b.bottom, ime.bottom));
      // The WebView below sees no insets: nothing to lay out under, no double keyboard resize.
      return new WindowInsetsCompat.Builder(insets)
        .setInsets(bars, Insets.NONE)
        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
        .build();
    });
    ViewCompat.requestApplyInsets(decor);
  }

  private static final List<Scope> SCOPES = Arrays.asList(
    new Scope("openid"), new Scope("email"), new Scope("profile"),
    new Scope("https://www.googleapis.com/auth/drive.file"),
    new Scope("https://www.googleapis.com/auth/drive.appdata"));

  /** Hand a sign-in result to the page (window.__sobelAuth in authAndroid.ts). */
  private void authReply(String id, String token, String error) {
    runOnUiThread(() -> getBridge().getWebView().evaluateJavascript(
      "window.__sobelAuth&&window.__sobelAuth(" + JSONObject.quote(id) + "," + (token == null ? "null" : JSONObject.quote(token)) + ","
        + (error == null ? "null" : JSONObject.quote(error)) + ")", null));
  }

  private void authorize(String id, boolean interactive) {
    AuthorizationRequest req = AuthorizationRequest.builder().setRequestedScopes(SCOPES).build();
    Identity.getAuthorizationClient(this).authorize(req)
      .addOnSuccessListener((result) -> {
        if (!result.hasResolution()) {
          authReply(id, result.getAccessToken(), null);
        } else if (!interactive || result.getPendingIntent() == null) {
          authReply(id, null, "needs_consent");
        } else {
          runOnUiThread(() -> {
            pendingAuth.add(id);
            if (pendingAuth.size() == 1) {
              authLauncher.launch(new IntentSenderRequest.Builder(result.getPendingIntent().getIntentSender()).build());
            }
          });
        }
      })
      .addOnFailureListener((e) -> authReply(id, null, String.valueOf(e.getMessage())));
  }

  private class NativeBridge {
    /** Get a Google access token for Drive sync; replies through window.__sobelAuth. */
    @JavascriptInterface
    public void authorize(String id, boolean interactive) {
      MainActivity.this.authorize(id, interactive);
    }


    /** Display name of a content:// URI this app was granted (it has no file name in it). */
    @JavascriptInterface
    public String displayName(String uri) {
      try (Cursor c = getContentResolver().query(Uri.parse(uri), new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
        if (c != null && c.moveToFirst()) return c.getString(0);
      } catch (Exception ignored) {}
      return "";
    }

    /** Colour behind the status and navigation bars (#rrggbb), with icons that contrast. */
    @JavascriptInterface
    public void setBarColor(String hex) {
      final int color;
      try {
        color = Color.parseColor(hex);
      } catch (Exception e) {
        return;
      }
      runOnUiThread(() -> {
        View decor = getWindow().getDecorView();
        decor.setBackgroundColor(color);
        boolean light = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) > 150;
        WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(getWindow(), decor);
        ctl.setAppearanceLightStatusBars(light);
        ctl.setAppearanceLightNavigationBars(light);
      });
    }

    /** Full screen: hide the status and navigation bars (a swipe shows them briefly). */
    @JavascriptInterface
    public void setImmersive(boolean on) {
      runOnUiThread(() -> {
        WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (on) {
          ctl.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
          ctl.hide(WindowInsetsCompat.Type.systemBars());
        } else {
          ctl.show(WindowInsetsCompat.Type.systemBars());
        }
      });
    }

    @JavascriptInterface
    public boolean canRead(String uri) {
      try (InputStream in = getContentResolver().openInputStream(Uri.parse(uri))) {
        return in != null;
      } catch (Exception e) {
        return false;
      }
    }

    /** Start an outgoing file in the cache; returns its id ("" on failure). */
    @JavascriptInterface
    public String fileBegin() {
      try {
        File dir = outDir(MainActivity.this);
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete(); // one export at a time
        File f = File.createTempFile("out", ".pdf", dir);
        return f.getName();
      } catch (Exception e) {
        return "";
      }
    }

    @JavascriptInterface
    public boolean fileChunk(String id, String base64) {
      File f = outFile(id);
      if (f == null) return false;
      try (OutputStream out = new FileOutputStream(f, true)) {
        out.write(Base64.decode(base64, Base64.DEFAULT));
        return true;
      } catch (Exception e) {
        return false;
      }
    }

    /**
     * Save the finished file under Downloads. Returns "downloads" when saved there,
     * "shared" when the share sheet was opened instead (Android 8–9, where writing
     * to Downloads needs a storage permission we don't ask for), "" on failure.
     */
    @JavascriptInterface
    public String fileSave(String id, String name) {
      File f = outFile(id);
      if (f == null) return "";
      String safe = sanitise(name);
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          ContentValues v = new ContentValues();
          v.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
          v.put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf");
          v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
          Uri dest = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
          if (dest == null) return "";
          try (InputStream in = new FileInputStream(f); OutputStream out = getContentResolver().openOutputStream(dest)) {
            copy(in, out);
          }
          f.delete();
          return "downloads";
        }
        File named = new File(f.getParentFile(), safe);
        if (!f.renameTo(named)) return "";
        Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", named);
        Intent send = new Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        runOnUiThread(() -> startActivity(Intent.createChooser(send, safe)));
        return "shared";
      } catch (Exception e) {
        return "";
      }
    }

    /** Open the system print dialog for the finished file (vector output, all pages). */
    @JavascriptInterface
    public boolean filePrint(String id, String title) {
      File f = outFile(id);
      if (f == null) return false;
      runOnUiThread(() -> {
        PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
        pm.print(title, new PdfPrintAdapter(f, sanitise(title)), new PrintAttributes.Builder().build());
      });
      return true;
    }
  }

  /** Hands an existing PDF file to the print framework unchanged. */
  private static class PdfPrintAdapter extends PrintDocumentAdapter {
    private final File file;
    private final String name;

    PdfPrintAdapter(File file, String name) {
      this.file = file;
      this.name = name;
    }

    @Override
    public void onLayout(PrintAttributes oldAttrs, PrintAttributes newAttrs, CancellationSignal cancel, LayoutResultCallback cb, Bundle extras) {
      if (cancel.isCanceled()) {
        cb.onLayoutCancelled();
        return;
      }
      cb.onLayoutFinished(new PrintDocumentInfo.Builder(name).setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build(), true);
    }

    @Override
    public void onWrite(PageRange[] pages, ParcelFileDescriptor dest, CancellationSignal cancel, WriteResultCallback cb) {
      try (InputStream in = new FileInputStream(file); OutputStream out = new FileOutputStream(dest.getFileDescriptor())) {
        copy(in, out);
        cb.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
      } catch (Exception e) {
        cb.onWriteFailed(e.getMessage());
      }
    }
  }

  private static File outDir(Context ctx) {
    File dir = new File(ctx.getCacheDir(), "out");
    dir.mkdirs();
    return dir;
  }

  /** The cache file for an id from fileBegin, or null for anything else (no path tricks). */
  private File outFile(String id) {
    if (id == null || !id.matches("out[0-9A-Za-z_-]*\\.pdf")) return null;
    File f = new File(outDir(this), id);
    return f.exists() ? f : null;
  }

  private static String sanitise(String name) {
    String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
    if (n.isEmpty()) n = "document.pdf";
    if (!n.toLowerCase().endsWith(".pdf")) n += ".pdf";
    return n;
  }

  private static void copy(InputStream in, OutputStream out) throws java.io.IOException {
    byte[] buf = new byte[1 << 16];
    for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
  }

  @Override
  protected void onNewIntent(Intent intent) {
    normalise(intent);
    super.onNewIntent(intent);
  }

  @SuppressWarnings("deprecation") // the typed overload only exists on Android 13+
  private static void normalise(Intent intent) {
    if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
    Uri stream = Build.VERSION.SDK_INT >= 33
      ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
      : intent.getParcelableExtra(Intent.EXTRA_STREAM);
    if (stream == null) return;
    intent.setAction(Intent.ACTION_VIEW);
    intent.setDataAndType(stream, "application/pdf");
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
  }
}
