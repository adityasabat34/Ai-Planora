import { createServer } from "node:http";

const profile = {
  id: "fixture-user",
  fullName: "Fixture User",
  email: "fixture@example.com",
  username: null,
  emailVerified: true,
  onboardingRequired: true,
};

const server = createServer(async (request, response) => {
  const cookies = request.headers.cookie ?? "";

  if (request.url === "/auth/login" && request.method === "POST") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let credentials;
    try {
      credentials = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      credentials = null;
    }
    response.setHeader("Content-Type", "application/json");
    if (credentials?.email !== "fixture@example.com" || credentials?.password !== "fixture-password") {
      response.statusCode = 401;
      response.end(JSON.stringify({ message: "Invalid email or password" }));
      return;
    }
    response.setHeader("Set-Cookie", [
      "access_token=fixture; Path=/; HttpOnly; SameSite=Strict",
      "refresh_token=fixture; Path=/auth; HttpOnly; SameSite=Strict",
    ]);
    response.end(JSON.stringify({
      ...profile,
      token: "fixture-access-token",
    }));
  } else if (request.url === "/auth/logout" && request.method === "POST") {
    response.statusCode = 204;
    response.setHeader("Set-Cookie", [
      "access_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict",
      "refresh_token=; Path=/auth; Max-Age=0; HttpOnly; SameSite=Strict",
    ]);
    response.end();
  } else if (request.url === "/auth/refresh" && request.method === "POST") {
    response.setHeader("Content-Type", "application/json");
    if (!cookies.includes("refresh_token=fixture")) {
      response.statusCode = 401;
      response.end(JSON.stringify({ message: "Invalid or expired refresh token" }));
      return;
    }
    response.setHeader("Set-Cookie", "access_token=fixture; Path=/; HttpOnly; SameSite=Strict");
    response.end(JSON.stringify({ token: "fixture-renewed-access-token" }));
  } else if (request.url === "/users/me") {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("X-Fixture-Has-Refresh-Cookie", String(cookies.includes("refresh_token=fixture")));
    if (!cookies.includes("access_token=fixture")) {
      response.statusCode = 401;
      response.end(JSON.stringify({ message: "Invalid or expired access token" }));
      return;
    }
    response.end(JSON.stringify(profile));
  } else if (request.url === "/") {
    response.end("API fixture ready");
  } else {
    response.statusCode = 404;
    response.end();
  }
});

server.listen(3101, "127.0.0.1");
