import { render, screen } from '@testing-library/react';
import ErrorModal from './ErrorModal';

test('a receipt error keeps the warning to check the wallet before retrying', () => {
    const error = new Error('Operation receipt is unavailable.');
    render(<ErrorModal open close={jest.fn()} errType="confirmError" error={error} />);
    expect(screen.getByText(error.message)).toBeInTheDocument();
    expect(screen.getByText(/Check your wallet activity before retrying/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
});
