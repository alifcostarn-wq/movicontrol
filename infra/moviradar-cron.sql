select cron.schedule('moviradar-coleta-15m','*/15 * * * *','select moviradar.solicitar()');
