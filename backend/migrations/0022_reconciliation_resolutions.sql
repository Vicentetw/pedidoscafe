-- Conciliación como lista de tareas, etapa 1 (KNOWN_ISSUES 5.58, aprobado por
-- el dueño 2026-12-28): qué casos ya se resolvieron, quién y cuándo.
--
-- Sólo archiva: no cambia pagos, devoluciones, cajas ni ventas. El monto es
-- parte de la clave: si después cambia, el caso vuelve a aparecer.
--
-- Tabla nueva: el código viejo no la lee. El backend nuevo funciona sin ella
-- (muestra la lista pero no deja archivar).
CREATE TABLE reconciliation_resolutions (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tenant_id    BIGINT UNSIGNED NOT NULL,
  branch_id    BIGINT UNSIGNED NOT NULL,
  case_type    VARCHAR(16) NOT NULL,
  entity_id    BIGINT UNSIGNED NOT NULL,
  amount       DECIMAL(12,2) NOT NULL,
  resolution   VARCHAR(16) NOT NULL,
  label        VARCHAR(60) NOT NULL,
  case_at      TIMESTAMP NULL,
  resolved_by  BIGINT UNSIGNED NULL,
  resolved_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_recon_case (tenant_id, case_type, entity_id, amount),
  KEY idx_recon_branch (tenant_id, branch_id, id),
  CONSTRAINT fk_recon_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
