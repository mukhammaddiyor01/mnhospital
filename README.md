# MN Hospital API

Backend for [MN Hospital](https://mnhospital.uz/), a hospital platform for patients, doctors, receptionists and administrators. Web client: [mnhospital-next](https://github.com/mukhammaddiyor01/mnhospital-next).

## Features

- JWT authentication, role-based access control and refresh sessions
- Doctor, service and article catalog
- Appointment booking, scheduling, promotions and clinical reports
- Cash payments and Eximbay **sandbox** checkout
- Real-time messaging and notifications over WebSocket
- AI website assistant (Gemini or OpenAI), limited to public information

## Stack

NestJS · Apollo GraphQL · MongoDB (Mongoose) · WebSocket · Docker Compose

## Structure

- `apps/mnhospital-api`: GraphQL API
- `apps/mnhospital-batch`: scheduled jobs for service ranks and doctor scores
- `docs/`: design notes for sessions, booking, payments, messaging and security

## Run locally

```bash
npm ci
cp .env.example .env   # fill in your own values
npm run start:dev
npm run start:dev:batch
```

## Test and build

```bash
npm test
npm run build
```
