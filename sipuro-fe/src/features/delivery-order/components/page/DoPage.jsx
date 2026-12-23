import DoTable from '../allocated-do/DoTable';

// Custom Hooks
import { useDoPage } from '../../hooks/page/useDoPage';

const DoPage = ({ currentUser }) => {
    const { reloadTrigger } = useDoPage();

    return (
        <div style={{ padding: '0px 20px 20px 20px', fontFamily: 'sans-serif' }}>
            <DoTable
                currentUser={currentUser}
                reloadTrigger={reloadTrigger}
            />
        </div>
    );
}

export default DoPage;
