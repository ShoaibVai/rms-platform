import {
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  Skeleton,
  formatMoney,
  problemText,
} from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';

interface RecipeLine {
  ingredient_id: string;
  name: string;
  unit: string;
  qty_per_portion: string;
  cost_per_unit: string;
}

interface RecipeView {
  menu_item_id: string;
  name: string;
  base_price: string;
  yield_portions: number;
  plate_cost: string;
  margin: string;
  food_cost_pct: number;
  items: RecipeLine[];
}

interface Ingredient {
  id: string;
  name: string;
  unit: string;
  cost_per_unit: string;
}

interface DraftLine {
  ingredient_id: string;
  qty: string;
}

/** MGT-03 / SCR-13 / UI-34: recipe cost editor with live plate cost and margin. */
export function RecipesScreen(): JSX.Element {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<RecipeView | null>(null);
  const [yieldPortions, setYieldPortions] = useState(1);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const recipes = useQuery({
    queryKey: ['recipes'],
    queryFn: () => api.get<{ recipes: RecipeView[] }>('/a/recipes'),
  });
  const ingredients = useQuery({
    queryKey: ['recipe-ingredients'],
    queryFn: () => api.get<{ ingredients: Ingredient[] }>('/a/recipes/ingredients'),
  });

  if (recipes.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (recipes.isError || !recipes.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Recipes unavailable." onRetry={() => void recipes.refetch()} />
      </div>
    );
  }

  const open = (recipe: RecipeView): void => {
    setSelected(recipe);
    setYieldPortions(recipe.yield_portions);
    setLines(
      recipe.items.length > 0
        ? recipe.items.map((line) => ({
            ingredient_id: line.ingredient_id,
            qty: line.qty_per_portion,
          }))
        : [],
    );
    setMessage(null);
  };

  const save = async (): Promise<void> => {
    if (!selected) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.put(`/a/recipes/${selected.menu_item_id}`, {
        yield_portions: yieldPortions,
        items: lines
          .filter((line) => line.ingredient_id && line.qty.trim() !== '')
          .map((line) => ({
            ingredient_id: line.ingredient_id,
            qty_per_portion: line.qty,
          })),
      });
      setMessage('Recipe saved. Cost recalculated.');
      await queryClient.invalidateQueries({ queryKey: ['recipes'] });
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const available = ingredients.data?.ingredients ?? [];
  const costPreview = lines.reduce((sum, line) => {
    const ingredient = available.find((entry) => entry.id === line.ingredient_id);
    if (!ingredient) return sum;
    return sum + Number(ingredient.cost_per_unit) * (Number(line.qty) || 0);
  }, 0);
  const platePreview = costPreview / Math.max(1, yieldPortions);

  return (
    <div className="admin-shell space-y-5 pt-6">
      <header className="space-y-1">
        <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Recipes</p>
        <h1 className="rms-display m-0 text-4xl">Plate cost & margin</h1>
        <p className="m-0 text-sm text-muted">
          Ingredient cost comes from the inventory catalog; margin uses the branch base price.
        </p>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <Card className="overflow-x-auto p-0">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Dish</th>
                <th>Plate cost</th>
                <th>Margin</th>
                <th>Food cost</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {recipes.data.recipes.map((recipe) => (
                <tr key={recipe.menu_item_id}>
                  <td className="font-medium">{recipe.name}</td>
                  <td>{formatMoney(recipe.plate_cost)}</td>
                  <td>{formatMoney(recipe.margin)}</td>
                  <td>
                    <Badge tone={recipe.food_cost_pct > 35 ? 'danger' : 'ok'}>
                      {recipe.food_cost_pct}%
                    </Badge>
                  </td>
                  <td className="text-right">
                    <Button variant="ghost" onClick={() => open(recipe)}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <div className="space-y-4">
          {!selected ? (
            <Card className="p-4 text-sm text-muted">
              Select a dish to edit its ingredient lines.
            </Card>
          ) : (
            <Card className="space-y-3 p-4">
              <div className="flex items-start justify-between">
                <div>
                  <p className="m-0 font-semibold">{selected.name}</p>
                  <p className="m-0 text-xs text-muted">
                    base {formatMoney(selected.base_price)} · current plate{' '}
                    {formatMoney(selected.plate_cost)}
                  </p>
                </div>
                <Button variant="ghost" onClick={() => setSelected(null)}>
                  Close
                </Button>
              </div>

              <Field label="Yield (portions)">
                <input
                  className="rms-input"
                  type="number"
                  min={1}
                  value={yieldPortions}
                  onChange={(event) =>
                    setYieldPortions(Math.max(1, Number(event.target.value) || 1))
                  }
                />
              </Field>

              <div className="space-y-2">
                {lines.map((line, index) => {
                  const ingredient = available.find((entry) => entry.id === line.ingredient_id);
                  return (
                    <div key={index} className="flex items-center gap-2">
                      <select
                        className="rms-select flex-1"
                        value={line.ingredient_id}
                        onChange={(event) =>
                          setLines((current) =>
                            current.map((entry, position) =>
                              position === index
                                ? { ...entry, ingredient_id: event.target.value }
                                : entry,
                            ),
                          )
                        }
                      >
                        <option value="">Ingredient…</option>
                        {available.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name} ({entry.unit})
                          </option>
                        ))}
                      </select>
                      <input
                        className="rms-input w-24"
                        value={line.qty}
                        placeholder="0.0000"
                        onChange={(event) =>
                          setLines((current) =>
                            current.map((entry, position) =>
                              position === index ? { ...entry, qty: event.target.value } : entry,
                            ),
                          )
                        }
                      />
                      <Button
                        variant="danger"
                        onClick={() =>
                          setLines((current) => current.filter((_, position) => position !== index))
                        }
                      >
                        x
                      </Button>
                      {ingredient ? (
                        <span className="w-20 text-right text-xs text-muted">
                          {formatMoney(
                            String(Number(ingredient.cost_per_unit) * (Number(line.qty) || 0)),
                          )}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
                <Button
                  variant="ghost"
                  onClick={() =>
                    setLines((current) => [...current, { ingredient_id: '', qty: '' }])
                  }
                >
                  Add ingredient
                </Button>
              </div>

              <div className="flex items-center justify-between border-t border-line pt-2 text-sm">
                <span className="text-muted">Plate cost preview</span>
                <span className="font-semibold">{formatMoney(platePreview.toFixed(2))}</span>
              </div>
              <Button disabled={busy || lines.length === 0} onClick={() => void save()}>
                {busy ? 'Saving.' : 'Save recipe'}
              </Button>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
