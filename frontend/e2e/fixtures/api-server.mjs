import { createServer } from "node:http";

const profile = {
  id: "fixture-user",
  fullName: "Fixture User",
  email: "fixture@example.com",
  username: null,
  emailVerified: true,
  onboardingRequired: true,
};

const readyProfile = {
  ...profile,
  id: "ready-user",
  email: "ready@example.com",
  username: "ready",
  onboardingRequired: false,
};

const accounts = [profile, readyProfile];

function readSession(cookies, name) {
  return accounts.find((user) => cookies.split("; ").includes(`${name}=${user.id}`));
}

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
    const account = accounts.find((user) => user.email === credentials?.email);
    if (!account || credentials?.password !== "fixture-password") {
      response.statusCode = 401;
      response.end(JSON.stringify({ message: "Invalid email or password" }));
      return;
    }
    response.setHeader("Set-Cookie", [
      `access_token=${account.id}; Path=/; HttpOnly; SameSite=Strict`,
      `refresh_token=${account.id}; Path=/auth; HttpOnly; SameSite=Strict`,
    ]);
    response.end(JSON.stringify({
      ...account,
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
    const account = readSession(cookies, "refresh_token");
    if (!account) {
      response.statusCode = 401;
      response.end(JSON.stringify({ message: "Invalid or expired refresh token" }));
      return;
    }
    response.setHeader("Set-Cookie", `access_token=${account.id}; Path=/; HttpOnly; SameSite=Strict`);
    response.end(JSON.stringify({ token: "fixture-renewed-access-token" }));
  } else if (request.url === "/users/me") {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("X-Fixture-Has-Refresh-Cookie", String(!!readSession(cookies, "refresh_token")));
    const account = readSession(cookies, "access_token");
    if (!account) {
      response.statusCode = 401;
      response.end(JSON.stringify({ message: "Invalid or expired access token" }));
      return;
    }
    response.end(JSON.stringify(account));
  } else if (request.url === "/") {
    response.end("API fixture ready");
  } else {
    response.statusCode = 404;
    response.end();
  }
});

server.listen(3101, "127.0.0.1");
