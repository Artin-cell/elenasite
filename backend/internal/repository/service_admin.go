package repository

import (
	"context"
	"fmt"

	"github.com/google/uuid"
)

// HasAppointments сообщает, есть ли записи (в любом статусе) на услугу.
func (r *ServiceRepo) HasAppointments(ctx context.Context, id uuid.UUID) (bool, error) {
	var exists bool
	err := r.db.GetContext(ctx, &exists,
		`select exists(select 1 from appointments where service_id = $1)`, id)
	return exists, err
}

// DeleteIfUnused удаляет услугу, только если на неё нет записей.
// Возвращает false, если удалять было нечего (услуги нет или появились записи).
func (r *ServiceRepo) DeleteIfUnused(ctx context.Context, id uuid.UUID) (bool, error) {
	res, err := r.db.ExecContext(ctx, `
		delete from services s
		where s.id = $1
		  and not exists (select 1 from appointments a where a.service_id = s.id)
	`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// Move swaps sort_order with the adjacent service.
func (r *ServiceRepo) Move(ctx context.Context, id uuid.UUID, direction string) error {
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current int
	if err := tx.GetContext(ctx, &current, `select sort_order from services where id = $1 for update`, id); err != nil {
		return err
	}
	op := "<"
	order := "desc"
	if direction == "down" {
		op = ">"
		order = "asc"
	}
	var other struct {
		ID        uuid.UUID `db:"id"`
		SortOrder int       `db:"sort_order"`
	}
	q := fmt.Sprintf(`select id, sort_order from services where sort_order %s $1 order by sort_order %s, id %s limit 1 for update`, op, order, order)
	if err := tx.GetContext(ctx, &other, q, current); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `update services set sort_order = case when id = $1 then $3::integer when id = $2 then $4::integer end where id in ($1,$2)`, id, other.ID, other.SortOrder, current); err != nil {
		return err
	}
	return tx.Commit()
}
