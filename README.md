# Slot recommendation platform

React dashboard with a MongoDB/Express API, scoped Socket.IO live updates, Python demand forecasting, and QR-coded tickets/appointments. The dashboard includes live queue controls, token issuance, booking, counter setup, staff and service management, a waiting-room display, and traffic analytics.

## Run locally

1. Install Node.js, Python 3, and MongoDB.
2. Copy `.env.example` to `.env`. Set `MONGODB_URI`, a `JWT_SECRET` of at least 32 characters, `APP_TIMEZONE` to an IANA timezone (for example, `America/Los_Angeles`), and the initial `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters). The administrator account is created once on startup; changing these variables does not reset an existing password. Generate a secret with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
3. Run `npm install` and `npm run seed` to create the demo services, counters, 30 days of historical token traffic, and sample appointments. The seed is idempotent.
4. Start the API with `npm run dev` and the forecast service with `npm run dev:forecast` in separate terminals.
5. In another terminal, copy `frontend/.env.example` to `frontend/.env`, run `npm --prefix frontend install`, then start the dashboard with `npm run dev:frontend`.

The API listens on port `5000`, the dashboard on port `5173`, and the forecast service on port `8000` by default. `GET /health` reports MongoDB and forecast-service health; `GET /health/live` checks API process liveness. Recommendations use a short-lived forecast cache and fall back to Node-side historical estimates when Python is unavailable.

The React dashboard uses separate browser routes: `/` (overview), `/queue`, `/recommendations`, `/appointments`, `/analytics`, `/services`, `/admin/tokens`, and `/display`. Student accounts use the student portal; staff accounts are managed by an administrator.

## API

All API routes are under `/api`.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/auth/register` | Register a student account (`name`, `email`, `password`; minimum 8-character password) |
| `POST` | `/auth/login` | Sign in and receive a bearer session token |
| `GET` | `/auth/me` | Return the signed-in account |
| `POST` | `/auth/logout` | Revoke the current session |
| `GET` | `/services` | List active services |
| `POST` | `/services` | Add a service (administrator only) |
| `PATCH` / `DELETE` | `/services/:id` | Update or deactivate a service (administrator only) |
| `GET` | `/staff` | List staff accounts (administrator only) |
| `POST` | `/staff` | Create a staff account (administrator only) |
| `PATCH` / `DELETE` | `/staff/:id` | Update or deactivate a staff account |
| `POST` | `/counters` | Create a counter (`name`, `code`, `services`, `capacity`, `avgServiceMinutes`, `operatingHours`, `daysOfWeek`, `breaks`, `slotDurationMinutes`) |
| `GET` | `/counters` | List counters |
| `PATCH` | `/counters/:id` | Update counter configuration or active status |
| `POST` | `/tokens` | Signed-in student issues a live token (`service`, optional `customerName` and `counterId`); response includes assigned counter, queue position, and estimated wait |
| `POST` | `/tokens/:id/cancel` | Cancel the signed-in student's own waiting token |
| `GET` | `/me/tokens` | List the signed-in student's latest 50 tickets with live queue position and wait |
| `GET` | `/me/appointments` | List the signed-in student's latest 50 appointments |
| `GET` | `/admin/tokens?status=&code=&service=&from=&to=&page=&limit=` | Administrator-only filtered and paginated token registry |
| `GET` | `/public/tickets/:code` | Return privacy-limited token/appointment status for the QR link |
| `GET` | `/display` | Public waiting-room board, with no customer details |
| `GET` | `/board?counterId=` | Staff-only live board for today's waiting and serving tokens |
| `PATCH` | `/tokens/:id/status` | Move a token to `serving`, `completed`, `no_show`, or `cancelled` |
| `GET` | `/recommendations?service=&from=&limit=` | Rank available operating slots using queue load, reservations, and the last 30 days of demand |
| `GET` | `/appointments?status=&from=&to=&page=&limit=` | List upcoming or filtered and paginated appointments |
| `POST` | `/appointments` | Book an aligned operating slot (`service`, `customerName`, `scheduledAt`, optional `counterId`) |
| `POST` | `/appointments/:id/cancel` | Cancel an appointment (owner or staff) |
| `POST` | `/appointments/:id/check-in` | Check in a booked appointment and issue its token |
| `POST` | `/appointments/:id/no-show` | Mark an appointment as a no-show |
| `GET` | `/analytics?from=&to=` | Return totals, no-show rate, average service duration, hourly traffic, and counter breakdown |

Send the login/register token as `Authorization: Bearer <token>` for protected API requests. Student registration always creates a student account; public registration cannot grant staff or administrator access. Administrator access is provisioned using `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the backend environment. Queue management, counter setup, analytics, appointment operations, and the token registry require a staff or administrator account; catalog and staff management require an administrator. Students can issue and cancel their own waiting tickets, see only their own tickets and appointments, and follow ticket status using the public QR lookup.

Recommendations look ahead up to eight hours, exclude closed, past, break, and fully booked slots, and include a forecast source and reason. Node sends 30 days of hourly service counts, including zero-count hours, to Python; Python combines recent/older averages with same-weekday, same-hour patterns. If Python is unavailable, Node uses cached historical estimates and live queue load rather than failing the request. Queue waits include all waiting and serving services on a counter, weighted by each service's observed or configured duration.

Counter operating hours, active weekdays, break windows, and appointment slot duration are configured in Counter setup. Counters with an empty supported-services list accept all active services.

Issued tokens and appointments include a random public code. The frontend encodes a status-only link as a QR code; scanning it opens the public ticket view, which receives scoped live updates with polling fallback. The QR lookup omits customer names and other personal details.

### Scan QR codes from a phone

`localhost` in a QR link refers to the device scanning it, not the computer running the app. To scan tickets on another device, connect both devices to the same network and:

1. Find the computer's LAN IPv4 address (for example, `192.168.1.25`).
2. Set `VITE_PUBLIC_APP_URL=http://192.168.1.25:5173` in `frontend/.env`.
3. Add that same frontend origin to `CLIENT_ORIGIN` in the backend `.env`, for example `http://localhost:5173,http://127.0.0.1:5173,http://192.168.1.25:5173`.
4. Restart the frontend and backend, then scan a newly generated QR code. Allow ports `5173` and `5000` through the computer's firewall if prompted.

The API URL defaults to the hostname used to open the dashboard, so opening `http://192.168.1.25:5173` on the phone makes its API requests go to `http://192.168.1.25:5000`. Set `VITE_API_URL` explicitly only if the API is hosted elsewhere.

## Tests

Run Node tests with `npm test`, Python forecast tests with `python -m unittest test_model.py` from `forecasting/`, and the production dashboard build with `npm --prefix frontend run build`.

The default rate limiter stores counts in process memory; use a shared rate-limit store before running multiple API instances.
