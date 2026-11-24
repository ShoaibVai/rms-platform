-- Storage tuning that Drizzle Kit cannot express.
ALTER TABLE inventory_movements SET (fillfactor = 90);
