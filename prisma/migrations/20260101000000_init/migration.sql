-- CreateTable
CREATE TABLE "Route" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "routeNumber" TEXT NOT NULL,
    "routeType" TEXT NOT NULL,
    "name" TEXT,
    "axis" TEXT,
    "directions" TEXT
);

-- CreateTable
CREATE TABLE "Milepost" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "routeId" TEXT NOT NULL,
    "milepost" REAL NOT NULL,
    "latitude" REAL NOT NULL,
    "longitude" REAL NOT NULL,
    "direction" TEXT,
    CONSTRAINT "Milepost_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Route_routeNumber_key" ON "Route"("routeNumber");

-- CreateIndex
CREATE INDEX "Milepost_routeId_idx" ON "Milepost"("routeId");

-- CreateIndex
CREATE INDEX "Milepost_routeId_milepost_idx" ON "Milepost"("routeId", "milepost");

-- CreateIndex
CREATE INDEX "Milepost_routeId_direction_idx" ON "Milepost"("routeId", "direction");

