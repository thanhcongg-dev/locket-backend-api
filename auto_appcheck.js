const headers = $request.headers || {};
const token = headers["X-Firebase-AppCheck"] || headers["x-firebase-appcheck"];
const ua = headers["User-Agent"] || headers["user-agent"] || "";

if (token) {
  $httpClient.post({
    url: "https://locket-backend-api.onrender.com/api/update-appcheck",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: token, userAgent: ua })
  }, function(error, response, data) {
    $done({});
  });
} else {
  $done({});
}
